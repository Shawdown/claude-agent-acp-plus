import { describe, it, expect, vi } from "vitest";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  parseExtraCommand,
  runExtraCommand,
  subtaskPrompt,
  userPromptsFromMessages,
  type ExtraCommandContext,
} from "../extra-commands.js";
import type { CliRunner } from "../plugin-command.js";

function gitRunner(results: Record<string, { code?: number; stdout?: string }>): CliRunner {
  return async (args) => {
    const key = Object.keys(results).find((prefix) => args.join(" ").startsWith(prefix));
    const result = key ? results[key] : { code: 1 };
    return { code: result.code ?? 0, stdout: result.stdout ?? "", stderr: "" };
  };
}

function context(overrides: Partial<ExtraCommandContext> = {}): ExtraCommandContext {
  return {
    sessionId: "s1",
    cwd: "/work",
    query: {
      rewindFiles: vi.fn(async () => ({
        canRewind: true,
        filesChanged: ["/work/a"],
        insertions: 1,
        deletions: 2,
      })),
      stopTask: vi.fn(async () => {}),
      applyFlagSettings: vi.fn(async () => {}),
    },
    signal: new AbortController().signal,
    runGit: gitRunner({}),
    runClaude: async () => ({ code: 0, stdout: "", stderr: "" }),
    userPrompts: async () => [],
    rewindConversation: vi.fn(async () => {}),
    clearConversation: vi.fn(async () => {}),
    forkSession: vi.fn(async () => ({ sessionId: "fork-1" })),
    changeCwd: vi.fn(),
    addedDirectories: () => [],
    addDirectory: vi.fn(),
    backgroundTasks: () => [],
    lastSideQuestion: () => undefined,
    rememberSideQuestion: vi.fn(),
    logError: () => {},
    ...overrides,
  };
}

const run = (text: string, ctx: ExtraCommandContext) =>
  runExtraCommand(parseExtraCommand(text)!, ctx);

describe("parseExtraCommand", () => {
  it("parses names, aliases, and arguments", () => {
    expect(parseExtraCommand("/rewind 2 code")).toEqual({ name: "rewind", args: "2 code" });
    expect(parseExtraCommand("/undo")).toEqual({ name: "rewind", args: "" });
    expect(parseExtraCommand("/bashes")).toEqual({ name: "tasks", args: "" });
    expect(parseExtraCommand("  /btw what is this?\nmore ")).toEqual({
      name: "btw",
      args: "what is this?\nmore",
    });
  });

  it("ignores other commands and prose", () => {
    expect(parseExtraCommand("/plugin")).toBeNull();
    expect(parseExtraCommand("/diffs")).toBeNull();
    expect(parseExtraCommand("please /diff")).toBeNull();
  });
});

describe("userPromptsFromMessages", () => {
  it("keeps human prompts with the uuid of the message before each", () => {
    const prompts = userPromptsFromMessages([
      { type: "user", uuid: "u1", message: { content: "first" } },
      { type: "assistant", uuid: "a1", message: { content: [{ type: "tool_use" }] } },
      { type: "user", uuid: "t1", message: { content: [{ type: "tool_result" }] } },
      { type: "user", uuid: "m1", message: { content: "<command-name>/model</command-name>" } },
      { type: "assistant", uuid: "a2", message: { content: [{ type: "text", text: "ok" }] } },
      { type: "user", uuid: "u2", message: { content: [{ type: "text", text: "second" }] } },
      { type: "user", uuid: "s1", parent_tool_use_id: "x", message: { content: "sub" } },
    ]);
    expect(prompts).toEqual([
      { uuid: "u1", previousUuid: undefined, text: "first" },
      { uuid: "u2", previousUuid: "a2", text: "second" },
    ]);
  });
});

describe("/rewind", () => {
  const prompts = async () => [
    { uuid: "u1", text: "first prompt" },
    { uuid: "u2", previousUuid: "a1", text: "second prompt" },
  ];

  it("lists prompts newest first with the code changed since each", async () => {
    const ctx = context({ userPrompts: prompts });
    const { markdown } = await run("/rewind", ctx);
    expect(markdown.indexOf("second prompt")).toBeLessThan(markdown.indexOf("first prompt"));
    expect(markdown).toContain("| 1 | second prompt | 1 file, +1 −2 |");
  });

  it("restores code and conversation by default", async () => {
    const ctx = context({ userPrompts: prompts });
    const { markdown } = await run("/rewind 1", ctx);
    expect(ctx.query.rewindFiles).toHaveBeenLastCalledWith("u2");
    expect(ctx.rewindConversation).toHaveBeenCalledWith("a1");
    expect(markdown).toContain("Restored the code to before prompt 1 (1 file, +1 −2)");
    expect(markdown).toContain("> second prompt");
  });

  it("restores only the code or only the conversation", async () => {
    const code = context({ userPrompts: prompts });
    await run("/rewind 1 code", code);
    expect(code.rewindConversation).not.toHaveBeenCalled();

    const conversation = context({ userPrompts: prompts });
    await run("/rewind 1 conversation", conversation);
    expect(conversation.query.rewindFiles).not.toHaveBeenCalled();
    expect(conversation.rewindConversation).toHaveBeenCalledWith("a1");
  });

  it("refuses the conversation rewind before the first prompt", async () => {
    const ctx = context({ userPrompts: prompts });
    const { markdown } = await run("/rewind 2 conversation", ctx);
    expect(ctx.rewindConversation).not.toHaveBeenCalled();
    expect(markdown).toContain("before its first prompt");
  });

  it("leaves the conversation alone when the code can't be restored", async () => {
    const ctx = context({ userPrompts: prompts });
    ctx.query.rewindFiles = vi.fn(async () => ({ canRewind: false, error: "no checkpoint" }));
    const { markdown } = await run("/rewind 1", ctx);
    expect(ctx.rewindConversation).not.toHaveBeenCalled();
    expect(markdown).toContain("Code not restored");
  });

  it("validates the number and mode", async () => {
    const ctx = context({ userPrompts: prompts });
    expect((await run("/rewind 3", ctx)).markdown).toContain("from 1 to 2");
    expect((await run("/rewind 1 files", ctx)).markdown).toContain("`both`");
  });
});

describe("/diff", () => {
  it("shows the stat, the patch, and untracked files", async () => {
    const ctx = context({
      runGit: gitRunner({
        "rev-parse --is-inside-work-tree": { stdout: "true\n" },
        "rev-parse --verify": { code: 0 },
        "diff --stat HEAD": { stdout: " a | 1 +\n" },
        "diff HEAD": { stdout: "diff --git a/a b/a\n+x\n" },
        "ls-files": { stdout: "new.txt\n" },
      }),
    });
    const { markdown } = await run("/diff", ctx);
    expect(markdown).toContain("```diff\ndiff --git a/a b/a");
    expect(markdown).toContain("- `new.txt`");
  });

  it("says when there is nothing to show or no repository", async () => {
    const clean = context({
      runGit: gitRunner({
        "rev-parse --is-inside-work-tree": { stdout: "true\n" },
        "rev-parse --verify": { code: 0 },
        diff: { stdout: "" },
        "ls-files": { stdout: "" },
      }),
    });
    expect((await run("/diff", clean)).markdown).toBe("No uncommitted changes.");
    expect((await run("/diff", context())).markdown).toContain("isn't inside a git repository");
  });
});

describe("/export", () => {
  it("writes the conversation to the named file in the working directory", async () => {
    const cwd = await fs.mkdtemp(path.join(os.tmpdir(), "export-"));
    const ctx = context({ cwd });
    ctx.query.exportConversation = async () => ({
      text: "> hi\n● hello",
      default_filename: "d.txt",
    });
    const { markdown } = await run("/export out/chat.txt", ctx);
    expect(await fs.readFile(path.join(cwd, "out/chat.txt"), "utf8")).toBe("> hi\n● hello\n");
    expect(markdown).toContain("chat.txt");
    await run("/export", ctx);
    expect(await fs.readFile(path.join(cwd, "d.txt"), "utf8")).toContain("hello");
  });
});

describe("/branch and /fork", () => {
  it("saves a named copy", async () => {
    const ctx = context();
    const { markdown } = await run("/branch try-two", ctx);
    expect(ctx.forkSession).toHaveBeenCalledWith("try-two");
    expect(markdown).toContain("claude --resume fork-1");
  });

  it("starts the copy in the background with the prompt", async () => {
    const runClaude = vi.fn(async () => ({ code: 0, stdout: "backgrounded · abc\n", stderr: "" }));
    const ctx = context({ runClaude });
    const { markdown } = await run("/fork write the docs", ctx);
    expect(runClaude).toHaveBeenCalledWith(
      ["--bg", "--resume", "fork-1", "write the docs"],
      "/work",
      expect.anything(),
    );
    expect(markdown).toContain("backgrounded · abc");
  });

  it("explains how to continue the copy when the background start fails", async () => {
    const ctx = context({
      runClaude: async () => ({ code: 1, stdout: "", stderr: "Workspace not trusted." }),
    });
    const { markdown } = await run("/fork", ctx);
    expect(markdown).toContain("Workspace not trusted.");
    expect(markdown).toContain("claude --resume fork-1");
  });
});

describe("/add-dir and /cd", () => {
  it("adds a directory through the flag settings", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "adddir-"));
    const ctx = context({ addedDirectories: () => ["/other"] });
    const { markdown } = await run(`/add-dir ${dir}`, ctx);
    expect(ctx.query.applyFlagSettings).toHaveBeenCalledWith({
      permissions: { additionalDirectories: ["/other", dir] },
    });
    expect(ctx.addDirectory).toHaveBeenCalledWith(dir);
    expect(markdown).toContain("Added");
  });

  it("refuses a path that is not a directory", async () => {
    const ctx = context();
    expect((await run("/add-dir /definitely/missing", ctx)).markdown).toContain(
      "isn't a directory",
    );
    expect(ctx.addDirectory).not.toHaveBeenCalled();
  });

  it("moves after answering the trust check", async () => {
    const ctx = context();
    ctx.query.setCwd = vi
      .fn()
      .mockResolvedValueOnce({ status: "needs_trust", directory: "/work/sub" })
      .mockResolvedValueOnce({ status: "ok", cwd: "/work/sub", changed: true });
    const outcome = await run("/cd sub", ctx);
    expect(ctx.query.setCwd).toHaveBeenLastCalledWith("/work/sub", {
      trustAccepted: true,
      trustedDirectory: "/work/sub",
    });
    expect(ctx.changeCwd).toHaveBeenCalledWith("/work/sub");
    expect(outcome.refreshCommands).toBe(true);
  });

  it("reports a rejected move", async () => {
    const ctx = context();
    ctx.query.setCwd = async () => ({ status: "rejected", message: "Couldn't find it." });
    expect((await run("/cd nope", ctx)).markdown).toContain("Couldn't find it.");
    expect(ctx.changeCwd).not.toHaveBeenCalled();
  });
});

describe("/memory, /skills, /status", () => {
  it("lists memory files and toggles auto memory when allowed", async () => {
    const ctx = context();
    ctx.query.getMemoryDialog = async () => ({
      files: [
        { label: "Project instructions", path: "/work/CLAUDE.md", exists: true },
        { label: "User instructions", path: "/home/u/.claude/CLAUDE.md", exists: false },
      ],
      auto_memory: { enabled: true, toggleable: true, status: "on" },
    });
    const { markdown } = await run("/memory", ctx);
    expect(markdown).toContain("(file:///work/CLAUDE.md)");
    expect(markdown).toContain("(not created)");
    await run("/memory auto off", ctx);
    expect(ctx.query.applyFlagSettings).toHaveBeenCalledWith({ autoMemoryEnabled: false });
  });

  it("filters skills", async () => {
    const ctx = context();
    ctx.query.getSkillsDialog = async () => ({
      skills: [
        { name: "pdf", description: "PDF files", source: "user", state: "on", tokens: 10 },
        { name: "docx", description: "Word", source: "user", state: "on", tokens: 12 },
      ],
    });
    const { markdown } = await run("/skills pdf", ctx);
    expect(markdown).toContain("Skills (1)");
    expect(markdown).not.toContain("docx");
  });

  it("renders status sections", async () => {
    const ctx = context();
    ctx.query.getStatus = async () => ({
      sections: [{ title: "Session", rows: [{ label: "Version", value: "2.1.308" }] }],
    });
    expect((await run("/status", ctx)).markdown).toContain("| Version | 2.1.308 |");
  });
});

describe("/tasks", () => {
  const tasks = () => [
    { task_id: "t1", task_type: "local_bash", description: "npm test" },
    { task_id: "t2", task_type: "watcher", description: "ambient", ambient: true },
  ];

  it("lists non-ambient tasks", async () => {
    const { markdown } = await run("/tasks", context({ backgroundTasks: tasks }));
    expect(markdown).toContain("`t1`");
    expect(markdown).not.toContain("ambient");
  });

  it("shows output and stops a task", async () => {
    const ctx = context({ backgroundTasks: tasks });
    ctx.query.getTaskOutput = async () => ({ output: "PASS\n", truncated: true });
    expect((await run("/tasks output t1", ctx)).markdown).toContain("PASS");
    await run("/tasks stop t1", ctx);
    expect(ctx.query.stopTask).toHaveBeenCalledWith("t1");
  });
});

describe("/clear", () => {
  it("starts a fresh conversation and refreshes the commands", async () => {
    const ctx = context();
    const outcome = await run("/clear", ctx);
    expect(ctx.clearConversation).toHaveBeenCalledOnce();
    expect(outcome.refreshCommands).toBe(true);
    expect(outcome.markdown).toContain("fresh conversation");
    expect(parseExtraCommand("/reset")).toEqual({ name: "clear", args: "" });
    expect(parseExtraCommand("/new")).toEqual({ name: "clear", args: "" });
  });
});

describe("/btw and /subtask", () => {
  it("answers a side question and remembers it", async () => {
    const ctx = context();
    ctx.query.askSideQuestion = async () => ({ response: "It is 42." });
    const { markdown } = await run("/btw what is it?", ctx);
    expect(markdown).toContain("It is 42.");
    expect(markdown).toContain("Not added to the conversation");
    expect(ctx.rememberSideQuestion).toHaveBeenCalledWith({
      question: "what is it?",
      answer: "It is 42.",
    });
  });

  it("shows the last side question without an argument", async () => {
    const ctx = context({ lastSideQuestion: () => ({ question: "q", answer: "a" }) });
    expect((await run("/btw", ctx)).markdown).toContain("**Side question:** q");
  });

  it("builds a fork instruction for /subtask", () => {
    const prompt = subtaskPrompt("draft tests");
    expect(prompt).toContain('subagent_type "fork"');
    expect(prompt).toContain("run_in_background true");
    expect(prompt.endsWith("draft tests")).toBe(true);
  });
});
