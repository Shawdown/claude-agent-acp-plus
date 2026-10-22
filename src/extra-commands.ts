import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { AvailableCommand } from "@agentclientprotocol/sdk/unstable";
import type { Query, RewindFilesResult } from "@anthropic-ai/claude-agent-sdk";
import type { CliResult, CliRunner } from "./plugin-command.js";
import { escapeMarkdown } from "./usage-markdown.js";

export type ExtraCommandName =
  | "clear"
  | "export"
  | "diff"
  | "rewind"
  | "branch"
  | "fork"
  | "add-dir"
  | "cd"
  | "memory"
  | "skills"
  | "tasks"
  | "status"
  | "btw"
  | "subtask";

export type ExtraCommand = { name: ExtraCommandName; args: string };

const COMMAND_ALIASES: Record<string, ExtraCommandName> = {
  clear: "clear",
  reset: "clear",
  new: "clear",
  export: "export",
  diff: "diff",
  rewind: "rewind",
  checkpoint: "rewind",
  undo: "rewind",
  branch: "branch",
  fork: "fork",
  "add-dir": "add-dir",
  cd: "cd",
  memory: "memory",
  skills: "skills",
  tasks: "tasks",
  bashes: "tasks",
  status: "status",
  btw: "btw",
  subtask: "subtask",
};

export const EXTRA_COMMAND_NAMES: readonly string[] = Object.keys(COMMAND_ALIASES);

export const ADAPTER_OWNED_COMMANDS: ReadonlySet<string> = new Set(["clear"]);

export const EXTRA_AVAILABLE_COMMANDS: AvailableCommand[] = [
  {
    name: "clear",
    description: "Start a fresh conversation in this thread, keeping the model and settings",
    input: null,
  },
  {
    name: "rewind",
    description:
      "List earlier prompts, or rewind the code and/or the conversation to before one of them",
    input: { hint: "[<number> [both|code|conversation]]" },
  },
  {
    name: "branch",
    description:
      "Save a copy of the conversation at this point, so you can try another direction here",
    input: { hint: "[name]" },
  },
  {
    name: "fork",
    description:
      "Copy the conversation into a new background session; with a prompt it starts working on it",
    input: { hint: "[prompt]" },
  },
  {
    name: "export",
    description: "Export the conversation as plain text to a file",
    input: { hint: "[filename]" },
  },
  {
    name: "diff",
    description: "Show the uncommitted changes in the working tree",
    input: { hint: "[path]" },
  },
  {
    name: "add-dir",
    description: "Add a working directory for file access in this thread, or list them",
    input: { hint: "[path]" },
  },
  {
    name: "cd",
    description: "Move this thread to another working directory, keeping the conversation",
    input: { hint: "<path>" },
  },
  {
    name: "memory",
    description: "Show the CLAUDE.md files and auto memory, or turn auto memory on or off",
    input: { hint: "[auto on|off]" },
  },
  {
    name: "skills",
    description: "List the available skills",
    input: { hint: "[filter]" },
  },
  {
    name: "tasks",
    description: "List background tasks, show a task's output, or stop a task",
    input: { hint: "[output|stop <task id>]" },
  },
  {
    name: "status",
    description: "Show version, model, account, and connectivity",
    input: null,
  },
  {
    name: "btw",
    description: "Ask a side question without adding it to the conversation",
    input: { hint: "<question>" },
  },
  {
    name: "subtask",
    description:
      "Start a forked subagent that inherits this conversation and works on a task in the background",
    input: { hint: "<task>" },
  },
];

export function parseExtraCommand(text: string): ExtraCommand | null {
  const trimmed = text.trim();
  const match = /^\/([a-z][a-z-]*)(?:\s+([\s\S]*))?$/.exec(trimmed);
  if (!match) return null;
  const name = COMMAND_ALIASES[match[1]!];
  if (!name) return null;
  return { name, args: (match[2] ?? "").trim() };
}

export function subtaskPrompt(task: string): string {
  return [
    'Start a forked subagent for the task below: call the Agent tool with subagent_type "fork" and run_in_background true, a short description taken from the first words of the task, and the task as its prompt. Don\'t do the task yourself. After starting it, reply with one short line saying the fork is running.',
    "",
    "Task:",
    task,
  ].join("\n");
}

export type UserPrompt = { uuid: string; previousUuid?: string; text: string };

export type BackgroundTask = {
  task_id: string;
  task_type: string;
  description: string;
  subagent_type?: string;
  ambient?: boolean;
};

type ExportResponse = { text: string; default_filename?: string };
type SideQuestionResponse = { response: string; synthetic?: boolean } | null;
type SetCwdResponse =
  | { status: "ok"; cwd: string; changed?: boolean }
  | { status: "needs_trust"; directory: string }
  | { status: "rejected"; reason?: string; message?: string };
type MemoryDialog = {
  files?: { kind?: string; path: string; label?: string; description?: string; exists?: boolean }[];
  folders?: { path: string; label?: string; description?: string }[];
  auto_memory?: { enabled?: boolean; toggleable?: boolean; status?: string };
};
type SkillsDialog = {
  skills?: {
    name: string;
    display_name?: string;
    description?: string;
    source?: string;
    tokens?: number;
    state?: string;
  }[];
};
type StatusResponse = { sections?: { title: string; rows: { label: string; value: string }[] }[] };
type TaskOutputResponse = { output: string; total_bytes?: number; truncated?: boolean };
type PermissionRulesResponse = {
  state?: { workspaceDirectories?: { path: string; source?: string }[]; originalCwd?: string };
};

export type ExtendedQuery = Pick<Query, "rewindFiles" | "stopTask" | "applyFlagSettings"> & {
  exportConversation?(): Promise<ExportResponse>;
  askSideQuestion?(
    question: string,
    options?: { signal?: AbortSignal },
  ): Promise<SideQuestionResponse>;
  setCwd?(
    directory: string,
    options?: { trustAccepted?: boolean; trustedDirectory?: string },
  ): Promise<SetCwdResponse>;
  getMemoryDialog?(): Promise<MemoryDialog>;
  getSkillsDialog?(): Promise<SkillsDialog>;
  getStatus?(): Promise<StatusResponse>;
  getTaskOutput?(taskId: string): Promise<TaskOutputResponse>;
  listPermissionRules?(): Promise<PermissionRulesResponse>;
};

export interface ExtraCommandContext {
  sessionId: string;
  cwd: string;
  query: ExtendedQuery;
  signal: AbortSignal;
  runGit: CliRunner;
  runClaude: CliRunner;
  userPrompts(): Promise<UserPrompt[]>;
  rewindConversation(previousUuid: string): Promise<void>;
  clearConversation(): Promise<void>;
  forkSession(title?: string): Promise<{ sessionId: string }>;
  changeCwd(cwd: string): void;
  addedDirectories(): string[];
  addDirectory(directory: string): void;
  backgroundTasks(): BackgroundTask[];
  lastSideQuestion(): { question: string; answer: string } | undefined;
  rememberSideQuestion(entry: { question: string; answer: string }): void;
  logError(message: string): void;
}

export type ExtraCommandOutcome = { markdown: string; refreshCommands?: boolean };

const REWIND_LIST_LIMIT = 15;
const DIFF_LIMIT = 60_000;

export async function runExtraCommand(
  command: ExtraCommand,
  ctx: ExtraCommandContext,
): Promise<ExtraCommandOutcome> {
  switch (command.name) {
    case "clear":
      await ctx.clearConversation();
      return {
        markdown:
          "Started a fresh conversation. Claude no longer sees anything above; Zed still shows it.",
        refreshCommands: true,
      };
    case "export":
      return exportCommand(command.args, ctx);
    case "diff":
      return diffCommand(command.args, ctx);
    case "rewind":
      return rewindCommand(command.args, ctx);
    case "branch":
      return branchCommand(command.args, ctx);
    case "fork":
      return forkCommand(command.args, ctx);
    case "add-dir":
      return addDirCommand(command.args, ctx);
    case "cd":
      return cdCommand(command.args, ctx);
    case "memory":
      return memoryCommand(command.args, ctx);
    case "skills":
      return skillsCommand(command.args, ctx);
    case "tasks":
      return tasksCommand(command.args, ctx);
    case "status":
      return statusCommand(ctx);
    case "btw":
      return btwCommand(command.args, ctx);
    case "subtask":
    default:
      return {
        markdown: "Describe the task, for example `/subtask draft unit tests for the parser`.",
      };
  }
}

const unsupported = (what: string): ExtraCommandOutcome => ({
  markdown: `This version of Claude Code doesn't support ${what} from an editor.`,
});

async function exportCommand(args: string, ctx: ExtraCommandContext): Promise<ExtraCommandOutcome> {
  if (!ctx.query.exportConversation) return unsupported("exporting the conversation");
  const exported = await ctx.query.exportConversation();
  if (!exported.text.trim()) return { markdown: "There's nothing to export yet." };
  const name = args || exported.default_filename || `conversation-${Date.now()}.txt`;
  const target = path.resolve(ctx.cwd, expandHome(name));
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, exported.text.endsWith("\n") ? exported.text : `${exported.text}\n`);
  const lines = exported.text.split("\n").length;
  return { markdown: `Exported the conversation (${lines} lines) to ${fileLink(target)}.` };
}

async function diffCommand(args: string, ctx: ExtraCommandContext): Promise<ExtraCommandOutcome> {
  const inside = await ctx.runGit(["rev-parse", "--is-inside-work-tree"], ctx.cwd, ctx.signal);
  if (inside.code !== 0 || inside.stdout.trim() !== "true") {
    return { markdown: `${inlineCode(ctx.cwd)} isn't inside a git repository.` };
  }
  const pathspec = args ? ["--", args] : [];
  const hasHead =
    (await ctx.runGit(["rev-parse", "--verify", "--quiet", "HEAD"], ctx.cwd, ctx.signal)).code ===
    0;
  const base = hasHead ? ["HEAD"] : ["--cached"];
  const stat = await ctx.runGit(["diff", "--stat", ...base, ...pathspec], ctx.cwd, ctx.signal);
  const patch = await ctx.runGit(["diff", ...base, ...pathspec], ctx.cwd, ctx.signal);
  const untracked = await ctx.runGit(
    ["ls-files", "--others", "--exclude-standard", ...pathspec],
    ctx.cwd,
    ctx.signal,
  );
  if (stat.code !== 0 || patch.code !== 0) return { markdown: failure("read the diff", patch) };
  const untrackedFiles = untracked.stdout.split("\n").filter(Boolean);
  if (!patch.stdout.trim() && untrackedFiles.length === 0) {
    return { markdown: "No uncommitted changes." };
  }
  const parts: string[] = [];
  if (stat.stdout.trim()) parts.push(fence(stat.stdout.trimEnd(), ""));
  if (patch.stdout.trim()) {
    const truncated = patch.stdout.length > DIFF_LIMIT;
    parts.push(
      fence(truncated ? patch.stdout.slice(0, DIFF_LIMIT) : patch.stdout.trimEnd(), "diff"),
    );
    if (truncated) {
      parts.push(
        `The diff is longer than ${DIFF_LIMIT.toLocaleString("en-US")} characters and was cut off. Pass a path, for example \`/diff src\`, to narrow it.`,
      );
    }
  }
  if (untrackedFiles.length > 0) {
    const shown = untrackedFiles.slice(0, 50).map((file) => `- ${inlineCode(file)}`);
    if (untrackedFiles.length > shown.length) {
      shown.push(`- and ${untrackedFiles.length - shown.length} more`);
    }
    parts.push(`**Untracked files (${untrackedFiles.length})**\n\n${shown.join("\n")}`);
  }
  return { markdown: parts.join("\n\n") };
}

type RewindMode = "both" | "code" | "conversation";

async function rewindCommand(args: string, ctx: ExtraCommandContext): Promise<ExtraCommandOutcome> {
  const prompts = (await ctx.userPrompts()).slice().reverse();
  if (prompts.length === 0) return { markdown: "There's nothing to rewind yet." };
  const words = args.split(/\s+/).filter(Boolean);
  if (words.length === 0) return { markdown: await rewindList(prompts, ctx) };
  const index = Number(words[0]);
  const mode = (words[1]?.toLowerCase() ?? "both") as RewindMode;
  if (!Number.isInteger(index) || index < 1 || index > prompts.length) {
    return {
      markdown: `Pick a prompt number from 1 to ${prompts.length}. Run \`/rewind\` to see the list.`,
    };
  }
  if (!["both", "code", "conversation"].includes(mode)) {
    return { markdown: "The mode is `both`, `code`, or `conversation`." };
  }
  const target = prompts[index - 1]!;
  const lines: string[] = [];
  if (mode !== "conversation") {
    let result: RewindFilesResult;
    try {
      const preview = await ctx.query.rewindFiles(target.uuid, { dryRun: true });
      result = preview.canRewind
        ? { ...preview, ...(await ctx.query.rewindFiles(target.uuid)) }
        : preview;
    } catch (error) {
      result = { canRewind: false, error: errorMessage(error) };
    }
    if (!result.canRewind) {
      lines.push(
        `**Code not restored:** ${escapeMarkdown(result.error ?? "no checkpoint for this prompt")}.`,
      );
      if (mode === "both") {
        lines.push("The conversation was left as it is.");
        return { markdown: lines.join("\n\n") };
      }
    } else {
      lines.push(`Restored the code to before prompt ${index}${formatFileCounts(result)}.`);
    }
  }
  if (mode !== "code") {
    if (!target.previousUuid) {
      lines.push(
        "The conversation can't be rewound to before its first prompt. Start a new thread instead.",
      );
    } else {
      await ctx.rewindConversation(target.previousUuid);
      lines.push(
        `Rewound the conversation: Claude no longer sees prompt ${index} or anything after it. Zed still shows those messages above. The prompt was:`,
        blockquote(target.text),
      );
    }
  }
  return { markdown: lines.join("\n\n") };
}

async function rewindList(prompts: UserPrompt[], ctx: ExtraCommandContext): Promise<string> {
  const shown = prompts.slice(0, REWIND_LIST_LIMIT);
  const rows: string[] = [];
  for (const [i, prompt] of shown.entries()) {
    let code: string;
    try {
      const preview = await ctx.query.rewindFiles(prompt.uuid, { dryRun: true });
      if (preview.canRewind) {
        const count = preview.filesChanged?.length ?? 0;
        code =
          count === 0
            ? "no file changes"
            : `${count} file${count === 1 ? "" : "s"}${formatLineCounts(preview)}`;
      } else {
        code = "no checkpoint";
      }
    } catch {
      code = "no checkpoint";
    }
    rows.push(`| ${i + 1} | ${escapeMarkdown(truncate(oneLine(prompt.text), 90))} | ${code} |`);
  }
  const more =
    prompts.length > shown.length
      ? [`Showing the latest ${shown.length} of ${prompts.length} prompts.`, ""]
      : [];
  return [
    "**Rewind to before a prompt**",
    "",
    "| # | Prompt | Code changed since |",
    "| --- | --- | --- |",
    ...rows,
    "",
    ...more,
    "Run `/rewind <number>` to restore both, or add `code` or `conversation` to restore only one.",
  ].join("\n");
}

async function branchCommand(args: string, ctx: ExtraCommandContext): Promise<ExtraCommandOutcome> {
  const copy = await ctx.forkSession(args || undefined);
  return {
    markdown: [
      `Saved a copy of the conversation as it is now${args ? ` named ${inlineCode(args)}` : ""}. Keep going here to try another direction; the copy stays as it was.`,
      `To open the copy, use Zed's thread history (**Import Threads**) or run ${inlineCode(`claude --resume ${copy.sessionId}`)} in a terminal.`,
    ].join("\n\n"),
  };
}

async function forkCommand(args: string, ctx: ExtraCommandContext): Promise<ExtraCommandOutcome> {
  const copy = await ctx.forkSession();
  const cliArgs = ["--bg", "--resume", copy.sessionId, ...(args ? [args] : [])];
  const result = await ctx.runClaude(cliArgs, ctx.cwd, ctx.signal);
  const resume = inlineCode(`claude --resume ${copy.sessionId}`);
  if (result.code !== 0) {
    return {
      markdown: [
        `Copied the conversation into session ${inlineCode(copy.sessionId)}, but couldn't start it in the background:`,
        fence(stripAnsi((result.stderr || result.stdout).trim()) || `exit code ${result.code}`, ""),
        `You can continue the copy with ${resume} in a terminal.`,
      ].join("\n\n"),
    };
  }
  const output = stripAnsi(result.stdout).trim();
  return {
    markdown: [
      args
        ? "Started a background session from a copy of this conversation. It's working on your prompt."
        : "Copied this conversation into a background session. It's waiting for instructions.",
      ...(output ? [fence(output, "")] : []),
      `Watch it with ${inlineCode("claude agents")}, or attach with ${resume}. You can keep working here.`,
    ].join("\n\n"),
  };
}

async function addDirCommand(args: string, ctx: ExtraCommandContext): Promise<ExtraCommandOutcome> {
  if (!args) {
    const listed = ctx.query.listPermissionRules
      ? await ctx.query.listPermissionRules()
      : undefined;
    const directories =
      listed?.state?.workspaceDirectories?.map((entry) => entry.path) ?? ctx.addedDirectories();
    const lines = [`**Working directory:** ${inlineCode(ctx.cwd)}`];
    lines.push(
      directories.length === 0
        ? "No additional directories. Add one with `/add-dir <path>`."
        : `**Additional directories**\n\n${directories.map((dir) => `- ${inlineCode(dir)}`).join("\n")}`,
    );
    return { markdown: lines.join("\n\n") };
  }
  const directory = path.resolve(ctx.cwd, expandHome(args));
  const stat = await fs.stat(directory).catch(() => undefined);
  if (!stat?.isDirectory()) return { markdown: `${inlineCode(directory)} isn't a directory.` };
  if (directory === ctx.cwd || ctx.addedDirectories().includes(directory)) {
    return { markdown: `${inlineCode(directory)} is already a working directory.` };
  }
  const directories = [...ctx.addedDirectories(), directory];
  await ctx.query.applyFlagSettings({ permissions: { additionalDirectories: directories } });
  ctx.addDirectory(directory);
  return {
    markdown: `Added ${inlineCode(directory)}. Claude can read and edit files there in this thread.`,
  };
}

async function cdCommand(args: string, ctx: ExtraCommandContext): Promise<ExtraCommandOutcome> {
  if (!args)
    return {
      markdown: `The working directory is ${inlineCode(ctx.cwd)}. Run \`/cd <path>\` to move.`,
    };
  if (!ctx.query.setCwd) return unsupported("changing the working directory");
  const directory = path.resolve(ctx.cwd, expandHome(args));
  let response = await ctx.query.setCwd(directory);
  if (response.status === "needs_trust") {
    response = await ctx.query.setCwd(directory, {
      trustAccepted: true,
      trustedDirectory: response.directory,
    });
  }
  if (response.status === "rejected") {
    return {
      markdown: `Couldn't move: ${escapeMarkdown(response.message ?? response.reason ?? "rejected")}`,
    };
  }
  if (response.status !== "ok") return { markdown: "Couldn't move to that directory." };
  ctx.changeCwd(response.cwd);
  return {
    markdown:
      response.changed === false
        ? `Already in ${inlineCode(response.cwd)}.`
        : `Moved this thread to ${inlineCode(response.cwd)}. The conversation is kept; Claude picks up that directory's CLAUDE.md and settings.`,
    refreshCommands: true,
  };
}

async function memoryCommand(args: string, ctx: ExtraCommandContext): Promise<ExtraCommandOutcome> {
  if (!ctx.query.getMemoryDialog) return unsupported("the memory overview");
  const words = args.toLowerCase().split(/\s+/).filter(Boolean);
  if (words[0] === "auto") {
    const dialog = await ctx.query.getMemoryDialog();
    if (words[1] !== "on" && words[1] !== "off")
      return { markdown: "Use `/memory auto on` or `/memory auto off`." };
    if (!dialog.auto_memory?.toggleable) {
      return {
        markdown: `Auto memory can't be changed here: ${escapeMarkdown(dialog.auto_memory?.status ?? "not available")}.`,
      };
    }
    await ctx.query.applyFlagSettings({ autoMemoryEnabled: words[1] === "on" });
    return {
      markdown: `Auto memory is ${words[1]} for this thread. To change it for every session, set \`autoMemoryEnabled\` in your settings.`,
    };
  }
  const dialog = await ctx.query.getMemoryDialog();
  const files = dialog.files ?? [];
  const rows = files.map(
    (file) =>
      `| ${escapeMarkdown(file.label ?? file.kind ?? "")} | ${file.exists ? fileLink(file.path) : `${inlineCode(file.path)} (not created)`} |`,
  );
  const parts = ["**Memory files**", "", "| Kind | File |", "| --- | --- |", ...rows];
  const folders = dialog.folders ?? [];
  if (folders.length > 0) {
    parts.push(
      "",
      "**Memory folders**",
      "",
      ...folders.map((folder) => `- ${fileLink(folder.path)}`),
    );
  }
  if (dialog.auto_memory) {
    parts.push(
      "",
      `**Auto memory:** ${escapeMarkdown(dialog.auto_memory.status ?? (dialog.auto_memory.enabled ? "on" : "off"))}`,
    );
  }
  parts.push(
    "",
    "Open a file from the list to edit it. A file marked not created can be created at that path.",
  );
  return { markdown: parts.join("\n") };
}

async function skillsCommand(args: string, ctx: ExtraCommandContext): Promise<ExtraCommandOutcome> {
  if (!ctx.query.getSkillsDialog) return unsupported("the skills list");
  const dialog = await ctx.query.getSkillsDialog();
  const needle = args.toLowerCase();
  const skills = (dialog.skills ?? [])
    .filter(
      (skill) =>
        !needle ||
        skill.name.toLowerCase().includes(needle) ||
        (skill.description ?? "").toLowerCase().includes(needle) ||
        (skill.source ?? "").toLowerCase().includes(needle),
    )
    .sort((a, b) => a.name.localeCompare(b.name));
  if (skills.length === 0) {
    return { markdown: needle ? `No skills match ${inlineCode(args)}.` : "No skills available." };
  }
  const rows = skills.map(
    (skill) =>
      `| ${escapeMarkdown(skill.display_name ?? skill.name)} | ${escapeMarkdown(skill.source ?? "")} | ${escapeMarkdown(skill.state ?? "")} | ${skill.tokens ?? ""} | ${escapeMarkdown(truncate(oneLine(skill.description ?? ""), 100))} |`,
  );
  return {
    markdown: [
      `**Skills (${skills.length})**`,
      "",
      "| Skill | Source | State | Tokens | Description |",
      "| --- | --- | --- | --- | --- |",
      ...rows,
    ].join("\n"),
  };
}

async function tasksCommand(args: string, ctx: ExtraCommandContext): Promise<ExtraCommandOutcome> {
  const [action, ...rest] = args.split(/\s+/).filter(Boolean);
  const taskId = rest.join(" ");
  const tasks = ctx.backgroundTasks().filter((task) => !task.ambient);
  if (!action || action === "list") {
    if (tasks.length === 0) return { markdown: "No background tasks are running." };
    const rows = tasks.map(
      (task) =>
        `| ${inlineCode(task.task_id)} | ${escapeMarkdown(task.subagent_type ?? task.task_type)} | ${escapeMarkdown(truncate(oneLine(task.description), 100))} |`,
    );
    return {
      markdown: [
        `**Background tasks (${tasks.length})**`,
        "",
        "| Task | Type | Description |",
        "| --- | --- | --- |",
        ...rows,
        "",
        "Run `/tasks output <task>` to see a task's output or `/tasks stop <task>` to stop it.",
      ].join("\n"),
    };
  }
  if ((action !== "output" && action !== "stop") || !taskId) {
    return { markdown: "Use `/tasks`, `/tasks output <task>`, or `/tasks stop <task>`." };
  }
  if (action === "stop") {
    await ctx.query.stopTask(taskId);
    return { markdown: `Asked task ${inlineCode(taskId)} to stop.` };
  }
  if (!ctx.query.getTaskOutput) return unsupported("reading task output");
  const output = await ctx.query.getTaskOutput(taskId);
  if (!output.output)
    return { markdown: `Task ${inlineCode(taskId)} hasn't written any output yet.` };
  return {
    markdown: [
      `**Output of ${inlineCode(taskId)}**${output.truncated ? " (last 8 KiB)" : ""}`,
      fence(stripAnsi(output.output).trimEnd(), ""),
    ].join("\n\n"),
  };
}

async function statusCommand(ctx: ExtraCommandContext): Promise<ExtraCommandOutcome> {
  if (!ctx.query.getStatus) return unsupported("the status overview");
  const status = await ctx.query.getStatus();
  const parts = (status.sections ?? []).map((section) =>
    [
      `**${escapeMarkdown(section.title)}**`,
      "",
      "| | |",
      "| --- | --- |",
      ...section.rows.map(
        (row) => `| ${escapeMarkdown(row.label)} | ${escapeMarkdown(row.value)} |`,
      ),
    ].join("\n"),
  );
  return { markdown: parts.length ? parts.join("\n\n") : "No status available." };
}

async function btwCommand(args: string, ctx: ExtraCommandContext): Promise<ExtraCommandOutcome> {
  if (!args) {
    const last = ctx.lastSideQuestion();
    if (!last) return { markdown: "Ask something with `/btw <question>`." };
    return { markdown: formatSideAnswer(last.question, last.answer) };
  }
  if (!ctx.query.askSideQuestion) return unsupported("side questions");
  const reply = await ctx.query.askSideQuestion(args, { signal: ctx.signal });
  if (!reply?.response) return { markdown: "Claude didn't answer the side question." };
  ctx.rememberSideQuestion({ question: args, answer: reply.response });
  return { markdown: formatSideAnswer(args, reply.response) };
}

function formatSideAnswer(question: string, answer: string): string {
  return [
    `**Side question:** ${escapeMarkdown(oneLine(question))}`,
    answer.trim(),
    "_Not added to the conversation._",
  ].join("\n\n");
}

export function isHumanPrompt(message: { type: string; message: unknown }): string | undefined {
  if (message.type !== "user") return undefined;
  const content = (message.message as { content?: unknown } | undefined)?.content;
  let text: string | undefined;
  if (typeof content === "string") {
    text = content;
  } else if (Array.isArray(content)) {
    if (content.some((block) => (block as { type?: string })?.type === "tool_result"))
      return undefined;
    text = content
      .filter((block) => (block as { type?: string })?.type === "text")
      .map((block) => (block as { text?: string }).text ?? "")
      .join("\n");
  }
  if (!text || !text.trim()) return undefined;
  const trimmed = text.trimStart();
  if (
    trimmed.startsWith("<command-name>") ||
    trimmed.startsWith("<local-command") ||
    trimmed.startsWith("<command-message>") ||
    trimmed.startsWith("<task-notification>") ||
    trimmed.startsWith("<system-reminder>")
  ) {
    return undefined;
  }
  return text;
}

export function userPromptsFromMessages(
  messages: { type: string; uuid: string; message: unknown; parent_tool_use_id?: string | null }[],
): UserPrompt[] {
  const prompts: UserPrompt[] = [];
  let previous: string | undefined;
  for (const message of messages) {
    if (message.parent_tool_use_id) continue;
    const text = isHumanPrompt(message);
    if (text !== undefined) prompts.push({ uuid: message.uuid, previousUuid: previous, text });
    previous = message.uuid;
  }
  return prompts;
}

function formatFileCounts(result: RewindFilesResult): string {
  const count = result.filesChanged?.length;
  if (count === undefined)
    return formatLineCounts(result) ? ` (${formatLineCounts(result).trim()})` : "";
  return ` (${count} file${count === 1 ? "" : "s"}${formatLineCounts(result)})`;
}

function formatLineCounts(result: RewindFilesResult): string {
  if (result.insertions === undefined && result.deletions === undefined) return "";
  return `, +${result.insertions ?? 0} −${result.deletions ?? 0}`;
}

function failure(what: string, result: CliResult): string {
  const detail = stripAnsi((result.stderr || result.stdout).trim());
  return detail
    ? `**Could not ${what}.**\n\n${fence(detail, "")}`
    : `**Could not ${what}** (exit code ${result.code}).`;
}

function expandHome(value: string): string {
  if (value === "~" || value.startsWith("~/")) {
    return path.join(process.env.HOME ?? process.env.USERPROFILE ?? "~", value.slice(1));
  }
  return value;
}

function fileLink(filePath: string): string {
  return `[${escapeMarkdown(filePath)}](${encodeURI(`file://${filePath.startsWith("/") ? "" : "/"}${filePath.replace(/\\/g, "/")}`)})`;
}

function inlineCode(value: string): string {
  const ticks = value.includes("`") ? "``" : "`";
  return `${ticks}${value}${ticks}`;
}

function fence(text: string, language: string): string {
  const marker = text.includes("```") ? "````" : "```";
  return `${marker}${language}\n${text}\n${marker}`;
}

function blockquote(text: string): string {
  return text
    .trim()
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function truncate(text: string, length: number): string {
  return text.length > length ? `${text.slice(0, length - 1)}…` : text;
}

function stripAnsi(text: string): string {
  return text.replace(new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[ -/]*[@-~]`, "g"), "");
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
