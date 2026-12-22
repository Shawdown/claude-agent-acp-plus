import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getSessionMessages, type SessionMessage } from "@anthropic-ai/claude-agent-sdk";
import { mkdir, mkdtemp, open, readdir, rm, symlink, writeFile } from "node:fs/promises";
import {
  transcriptAssistant,
  transcriptCompactBoundary,
  transcriptCompactSummary,
  transcriptUser,
  writeTranscript,
} from "./helpers.js";
import os from "node:os";
import path from "node:path";
import {
  promptCacheTtlSeconds,
  findTranscript,
  readHistoryAcrossCompactions,
  readResumedTail,
  readTranscriptEntries,
  readTranscriptEntriesOf,
  resumedModelFromTranscript,
} from "../resumed-session.js";

function assistant(
  model: unknown,
  nesting: Pick<SessionMessage, "parent_tool_use_id" | "parent_agent_id"> = {
    parent_tool_use_id: null,
    parent_agent_id: null,
  },
): SessionMessage {
  return {
    type: "assistant",
    uuid: crypto.randomUUID(),
    session_id: "session-id",
    ...nesting,
    message: { model },
  };
}

describe("resumedModelFromTranscript", () => {
  it("returns the last real assistant model", () => {
    expect(
      resumedModelFromTranscript([assistant("claude-sonnet-5"), assistant("claude-opus-5")]),
    ).toBe("claude-opus-5");
  });

  it("skips synthetic assistant records after the real response", () => {
    expect(resumedModelFromTranscript([assistant("claude-opus-5"), assistant("<synthetic>")])).toBe(
      "claude-opus-5",
    );
  });

  it("skips nested assistant records that can use a different model", () => {
    expect(
      resumedModelFromTranscript([
        assistant("claude-opus-5"),
        assistant("claude-haiku-4-5", {
          parent_tool_use_id: "task-tool-use",
          parent_agent_id: null,
        }),
      ]),
    ).toBe("claude-opus-5");
  });

  it("returns undefined when the transcript has no real assistant model", () => {
    expect(resumedModelFromTranscript([assistant("<synthetic>")])).toBeUndefined();
  });
});

describe("promptCacheTtlSeconds", () => {
  it("gives 1h when any 1h tokens were written, as the VS Code extension does", () => {
    expect(
      promptCacheTtlSeconds({
        cache_creation: { ephemeral_5m_input_tokens: 10, ephemeral_1h_input_tokens: 500 },
      }),
    ).toBe(3600);
  });

  it("gives 5m when only 5m tokens were written", () => {
    expect(
      promptCacheTtlSeconds({
        cache_creation: { ephemeral_5m_input_tokens: 10, ephemeral_1h_input_tokens: 0 },
      }),
    ).toBe(300);
  });

  it("gives undefined when nothing was written", () => {
    expect(
      promptCacheTtlSeconds({ cache_creation: { ephemeral_5m_input_tokens: 0 } }),
    ).toBeUndefined();
    expect(promptCacheTtlSeconds({ cache_read_input_tokens: 100 })).toBeUndefined();
    expect(promptCacheTtlSeconds(null)).toBeUndefined();
  });
});

describe("readTranscriptEntriesOf", () => {
  it("preserves Unicode separators and records spanning UTF-8 chunks without a final LF", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "claude-acp-history-"));
    try {
      const file = path.join(directory, "session.jsonl");
      const records = [
        { type: "user", text: "before" },
        { type: "assistant", text: "line\u2028paragraph\u2029" + "🙂".repeat(20_000) },
      ];
      await writeFile(file, records.map((record) => JSON.stringify(record)).join("\n"));
      const handle = await open(file, "r");
      const onMalformedLine = vi.fn();
      try {
        expect(
          await readTranscriptEntriesOf(file, handle, (await handle.stat()).size, {
            onMalformedLine,
          }),
        ).toEqual(records);
        expect(onMalformedLine).not.toHaveBeenCalled();
      } finally {
        await handle.close();
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it("defers records appended after the captured size", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "claude-acp-history-"));
    try {
      const file = path.join(directory, "session.jsonl");
      const first = { type: "user", uuid: "first" };
      const later = { type: "assistant", uuid: "later" };
      await writeFile(file, JSON.stringify(first) + "\n");
      const handle = await open(file, "a+");
      try {
        const { size } = await handle.stat();
        await handle.appendFile(JSON.stringify(later) + "\n");
        expect(await readTranscriptEntriesOf(file, handle, size)).toEqual([first]);
      } finally {
        await handle.close();
      }
      expect(await readTranscriptEntries(file)).toEqual([first, later]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe("readResumedTail", () => {
  let configDir: string;
  let originalConfigDir: string | undefined;

  beforeEach(async () => {
    configDir = await mkdtemp(path.join(os.tmpdir(), "claude-acp-resume-"));
    originalConfigDir = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = configDir;
  });

  afterEach(async () => {
    if (originalConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = originalConfigDir;
    await rm(configDir, { recursive: true, force: true });
  });

  async function transcript(sessionId: string, records: unknown[]): Promise<void> {
    const directory = path.join(configDir, "projects", "-workspace");
    await mkdir(directory, { recursive: true });
    await writeFile(
      path.join(directory, `${sessionId}.jsonl`),
      records.map((record) => JSON.stringify(record)).join("\n") + "\n",
    );
  }

  it("finds a readable transcript after a project lookup fails", async () => {
    const loop = path.join(configDir, "projects", "-a");
    await mkdir(path.dirname(loop), { recursive: true });
    await symlink(loop, loop);
    await expect(findTranscript("stored", { strict: true })).rejects.toMatchObject({
      code: "ELOOP",
    });
    await transcript("stored", []);
    expect(await findTranscript("stored", { strict: true })).toBe(
      path.join(configDir, "projects", "-workspace", "stored.jsonl"),
    );
  });

  it("finds no transcript outside the project directories", async () => {
    await transcript("../../outside", []);
    expect(await findTranscript("../../outside")).toBeUndefined();
  });

  const record = (model: string, extra: object = {}) => ({
    type: "assistant",
    uuid: crypto.randomUUID(),
    message: { role: "assistant", model, content: [{ type: "text", text: "ok" }] },
    ...extra,
  });
  const userLine = (text: string) => ({ type: "user", message: { role: "user", content: text } });

  it("skips empty transcript copies in global lookup", async () => {
    const projects = path.join(configDir, "projects");
    for (const directory of ["-workspace", "-empty"])
      await mkdir(path.join(projects, directory), { recursive: true });
    const [empty, nonempty] = await readdir(projects);
    await writeFile(path.join(projects, empty!, "copied.jsonl"), "");
    const selected = path.join(projects, nonempty!, "copied.jsonl");
    await writeFile(selected, JSON.stringify(record("claude-opus-5")) + "\n");
    expect(await findTranscript("copied")).toBe(selected);
  });

  it("reads the last real main-thread model across many backward reads", async () => {
    // The model record is followed by about 3 MB of later records.
    await transcript("long", [
      record("claude-sonnet-5"),
      record("claude-opus-5"),
      ...Array.from({ length: 3000 }, () => userLine("x".repeat(1000))),
      record("<synthetic>"),
      record("claude-haiku-4-5", { isSidechain: true }),
    ]);

    expect((await readResumedTail("long")).model).toBe("claude-opus-5");
  });

  it("reads a record that is longer than one backward read", async () => {
    await transcript("wide", [
      record("claude-opus-5", { padding: "y".repeat(200 * 1024) }),
      userLine("after"),
    ]);

    expect((await readResumedTail("wide")).model).toBe("claude-opus-5");
  });

  it("reads the first line of the file", async () => {
    await transcript("single", [record("claude-opus-5")]);

    expect((await readResumedTail("single")).model).toBe("claude-opus-5");
  });

  it("returns undefined when no real model is recorded", async () => {
    await transcript("none", [userLine("hello"), record("<synthetic>")]);

    expect((await readResumedTail("none")).model).toBeUndefined();
  });

  const prompt = (text: string, extra: object = {}) => ({ ...userLine(text), ...extra });

  it("reads the permission mode of the last main-thread user record", async () => {
    await transcript("mode", [
      prompt("first", { permissionMode: "plan" }),
      record("claude-opus-5"),
      prompt("second", { permissionMode: "bypassPermissions" }),
      record("claude-opus-5"),
      prompt("nested", { permissionMode: "default", isSidechain: true }),
      { type: "mode", mode: "normal" },
      userLine("tool result without a mode"),
    ]);

    expect(await readResumedTail("mode")).toEqual({
      model: "claude-opus-5",
      permissionMode: "bypassPermissions",
    });
  });

  it("reads a permission mode that is before the last model", async () => {
    await transcript("early-mode", [
      prompt("first", { permissionMode: "acceptEdits" }),
      ...Array.from({ length: 200 }, () => userLine("x".repeat(1000))),
      record("claude-opus-5"),
    ]);

    expect((await readResumedTail("early-mode")).permissionMode).toBe("acceptEdits");
  });

  it("ignores the permission-mode records of the CLI metadata block", async () => {
    await transcript("metadata-mode", [
      prompt("first", { permissionMode: "bypassPermissions", origin: { kind: "human" } }),
      record("claude-opus-5"),
      { type: "permission-mode", permissionMode: "auto", sessionId: "metadata-mode" },
    ]);

    expect((await readResumedTail("metadata-mode")).permissionMode).toBe("bypassPermissions");
  });

  it("gives no plan mode when a plan exit follows it", async () => {
    const planExit = { type: "attachment", attachment: { type: "plan_mode_exit" } };
    await transcript("plan-exit", [
      prompt("plan it", { permissionMode: "plan", origin: { kind: "human" } }),
      record("claude-opus-5"),
      planExit,
      record("claude-opus-5"),
    ]);
    await transcript("plan-exit-then-mode", [
      prompt("plan it", { permissionMode: "plan", origin: { kind: "human" } }),
      planExit,
      prompt("go", { permissionMode: "acceptEdits", origin: { kind: "human" } }),
      record("claude-opus-5"),
    ]);

    expect(await readResumedTail("plan-exit")).toEqual({ model: "claude-opus-5" });
    expect((await readResumedTail("plan-exit-then-mode")).permissionMode).toBe("acceptEdits");
  });

  it("stops the mode search at the last human prompt without a mode", async () => {
    await transcript("bounded", [
      prompt("old", { permissionMode: "bypassPermissions", origin: { kind: "human" } }),
      prompt("new", { origin: { kind: "human" } }),
      record("claude-opus-5"),
    ]);

    expect(await readResumedTail("bounded")).toEqual({ model: "claude-opus-5" });
  });

  it("reads the mode of the prompt before a compaction", async () => {
    await transcript("compacted", [
      prompt("old", { permissionMode: "plan", origin: { kind: "human" } }),
      { type: "system", subtype: "compact_boundary" },
      prompt("summary", { isCompactSummary: true }),
      record("claude-opus-5"),
    ]);

    expect((await readResumedTail("compacted")).permissionMode).toBe("plan");
  });

  it("returns no permission mode when the transcript records none", async () => {
    await transcript("no-mode", [userLine("hello"), record("claude-opus-5")]);

    expect(await readResumedTail("no-mode")).toEqual({ model: "claude-opus-5" });
  });

  const at = (time: string) => `2026-10-24T${time}.000Z`;
  const response = (time: string, usage: object, id = "message") => ({
    type: "assistant",
    uuid: crypto.randomUUID(),
    timestamp: at(time),
    message: {
      id,
      role: "assistant",
      model: "claude-opus-5",
      content: [{ type: "text", text: "ok" }],
      usage,
    },
  });
  const request = (time: string, extra: object = {}) => ({
    ...userLine("next"),
    timestamp: at(time),
    ...extra,
  });
  const read1h = { input_tokens: 5, cache_read_input_tokens: 1000 };
  const write1h = {
    input_tokens: 5,
    cache_creation_input_tokens: 40,
    cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 40 },
  };
  const write5m = {
    input_tokens: 5,
    cache_creation_input_tokens: 40,
    cache_creation: { ephemeral_5m_input_tokens: 40, ephemeral_1h_input_tokens: 0 },
  };

  it("anchors the cache window at the request before the last response", async () => {
    await transcript("cache", [
      request("09:59:00"),
      response("10:00:00", write5m, "first"),
      request("10:59:00"),
      request("10:59:30", { message: { role: "user", content: [{ type: "tool_result" }] } }),
      response("11:00:00", write1h, "second"),
      response("11:00:05", write1h, "second"),
      { ...record("<synthetic>"), timestamp: at("11:05:00") },
      { ...record("claude-haiku-4-5", { isSidechain: true }), timestamp: at("11:06:00") },
      { type: "last-prompt", lastPrompt: "next" },
      { type: "custom-title", customTitle: "title" },
    ]);

    expect((await readResumedTail("cache")).promptCache).toEqual({
      messageId: "second",
      anchorAt: Date.parse(at("10:59:30")),
      ttlSeconds: 3600,
    });
  });

  it("anchors at the response when no request precedes it", async () => {
    await transcript("cache-no-request", [response("11:00:00", write1h)]);

    expect((await readResumedTail("cache-no-request")).promptCache?.anchorAt).toBe(
      Date.parse(at("11:00:00")),
    );
  });

  it("takes the TTL of an earlier response when the last one only read the cache", async () => {
    await transcript("cache-chain", [
      response("10:00:00", write5m, "first"),
      request("10:01:00"),
      response("10:02:00", read1h, "second"),
    ]);

    expect((await readResumedTail("cache-chain")).promptCache).toEqual({
      messageId: "second",
      anchorAt: Date.parse(at("10:01:00")),
      ttlSeconds: 300,
    });
  });

  it("gives no TTL when the last response did not use the cache", async () => {
    await transcript("cache-unused", [
      response("10:00:00", write1h, "first"),
      request("10:01:00"),
      response("10:02:00", { input_tokens: 5 }, "second"),
    ]);

    expect((await readResumedTail("cache-unused")).promptCache).toEqual({
      messageId: "second",
      anchorAt: Date.parse(at("10:01:00")),
    });
  });

  it("marks the cache as compacted when a summary follows the last response", async () => {
    await transcript("cache-compacted", [
      request("10:00:00"),
      response("10:01:00", write1h),
      { type: "system", subtype: "compact_boundary", timestamp: at("10:05:00") },
      request("10:05:01", { isCompactSummary: true }),
    ]);

    expect((await readResumedTail("cache-compacted")).promptCache).toEqual({
      messageId: "message",
      anchorAt: Date.parse(at("10:00:00")),
      ttlSeconds: 3600,
      compactedAt: Date.parse(at("10:05:01")),
    });
  });

  it("ignores a compaction that a later response superseded", async () => {
    await transcript("cache-after-compaction", [
      request("10:05:01", { isCompactSummary: true }),
      request("10:06:00"),
      response("10:07:00", write1h),
    ]);

    expect((await readResumedTail("cache-after-compaction")).promptCache).toEqual({
      messageId: "message",
      anchorAt: Date.parse(at("10:06:00")),
      ttlSeconds: 3600,
    });
  });

  it("reads the cache window without the model when the caller has it", async () => {
    await transcript("cache-without-model", [request("10:59:00"), response("11:00:00", write1h)]);

    expect(await readResumedTail("cache-without-model", undefined, false)).toEqual({
      promptCache: {
        messageId: "message",
        anchorAt: Date.parse(at("10:59:00")),
        ttlSeconds: 3600,
      },
      contextUsedTokens: 45,
    });
  });

  it("reads the context occupancy of the last real response", async () => {
    await transcript("occupancy", [
      request("10:59:00"),
      response("11:00:00", { ...read1h, output_tokens: 300 }, "first"),
      request("11:01:00"),
      response("11:02:00", { ...read1h, cache_creation_input_tokens: 200, output_tokens: 50 }),
      { ...record("<synthetic>"), timestamp: at("11:05:00") },
    ]);

    expect((await readResumedTail("occupancy")).contextUsedTokens).toBe(1255);
  });

  it("reads no context occupancy when a compaction follows the last response", async () => {
    await transcript("occupancy-compacted", [
      request("10:00:00"),
      response("10:01:00", read1h),
      { type: "system", subtype: "compact_boundary", timestamp: at("10:05:00") },
      request("10:05:01", { isCompactSummary: true }),
    ]);

    expect((await readResumedTail("occupancy-compacted")).contextUsedTokens).toBeUndefined();
  });
});

describe("readHistoryAcrossCompactions", () => {
  const sessionId = "33333333-3333-4333-8333-333333333333";
  let configDir: string;
  let originalConfigDir: string | undefined;

  beforeEach(async () => {
    configDir = await mkdtemp(path.join(os.tmpdir(), "claude-acp-compacted-"));
    originalConfigDir = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = configDir;
  });

  afterEach(async () => {
    if (originalConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = originalConfigDir;
    await rm(configDir, { recursive: true, force: true });
  });

  const transcript = (records: Record<string, unknown>[], project = "-workspace") =>
    writeTranscript(path.join(configDir, "projects", project), sessionId, records);
  const user = transcriptUser;
  const assistant = transcriptAssistant;
  const boundary = transcriptCompactBoundary;
  const summary = (uuid: string) => transcriptCompactSummary(uuid, `Summary ${uuid}`);

  const texts = (messages: SessionMessage[]) =>
    messages.map((message) => {
      const content = (message.message as { content: unknown }).content;
      return typeof content === "string" ? content : (content as { text: string }[])[0]!.text;
    });

  it("reads the messages before each compaction", async () => {
    await transcript([
      user("u1", "hi"),
      assistant("a1", "Hello"),
      boundary("b1", "a1"),
      summary("s1"),
      user("u2", "next"),
      assistant("a2", "Next"),
      boundary("b2", "a2"),
      summary("s2"),
      user("u3", "identify yourself"),
      assistant("a3", "Claude"),
    ]);

    // getSessionMessages stops at the last boundary.
    const chain = await getSessionMessages(sessionId);
    expect(texts(chain)).toEqual(["Summary s2", "identify yourself", "Claude"]);
    expect(texts(await readHistoryAcrossCompactions(sessionId, chain))).toEqual([
      "hi",
      "Hello",
      "Summary s1",
      "next",
      "Next",
      "Summary s2",
      "identify yourself",
      "Claude",
    ]);
  });

  it("keeps the messages that a compaction preserved where they were said", async () => {
    // Claude Code 2.1.293 keeps u2 and a2 in the context after the summary,
    // and records them in both forms of preserved-message metadata.
    await transcript([
      user("u1", "hi"),
      assistant("a1", "Hello"),
      user("u2", "keep this"),
      assistant("a2", "Kept"),
      boundary("b1", "a2", {
        preservedSegment: { headUuid: "u2", anchorUuid: "s1", tailUuid: "a2" },
        preservedMessages: { anchorUuid: "s1", uuids: ["u2", "a2"] },
      }),
      summary("s1"),
      user("u3", "after"),
      assistant("a3", "After"),
    ]);

    // getSessionMessages moves the preserved messages after the summary.
    const chain = await getSessionMessages(sessionId);
    expect(texts(chain)).toEqual(["Summary s1", "keep this", "Kept", "after", "After"]);
    expect(texts(await readHistoryAcrossCompactions(sessionId, chain))).toEqual([
      "hi",
      "Hello",
      "keep this",
      "Kept",
      "Summary s1",
      "after",
      "After",
    ]);
  });

  it("links a boundary whose parent is not in the transcript to the last preserved message", async () => {
    // Claude Code lists "missing" in `allUuids`, but does not write it.
    await transcript([
      user("u1", "hi"),
      assistant("a1", "Hello"),
      boundary("b1", "missing", {
        preservedSegment: { headUuid: "a1", anchorUuid: "s1", tailUuid: "a1" },
        preservedMessages: { anchorUuid: "s1", uuids: ["a1"], allUuids: ["a1", "missing"] },
      }),
      summary("s1"),
      user("u2", "identify yourself"),
      assistant("a2", "Claude"),
    ]);
    const chain = await getSessionMessages(sessionId);
    const log = vi.fn();
    const error = vi.fn();

    expect(texts(await readHistoryAcrossCompactions(sessionId, chain, { log, error }))).toEqual([
      "hi",
      "Hello",
      "Summary s1",
      "identify yourself",
      "Claude",
    ]);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("linking it to the last preserved"));
    expect(error).not.toHaveBeenCalled();
  });

  it("keeps the link and logs when neither the parent nor the last preserved message is in the transcript", async () => {
    await transcript([
      user("u1", "hi"),
      assistant("a1", "Hello"),
      boundary("b1", "missing"),
      summary("s1"),
      user("u2", "identify yourself"),
    ]);
    const chain = await getSessionMessages(sessionId);
    const error = vi.fn();
    const onIncomplete = vi.fn();

    expect(
      texts(
        await readHistoryAcrossCompactions(sessionId, chain, { log: () => {}, error }, undefined, {
          onIncomplete,
        }),
      ),
    ).toEqual(["Summary s1", "identify yourself"]);
    expect(onIncomplete).toHaveBeenCalledWith();
    expect(error).toHaveBeenCalledWith(expect.stringContaining("leaving out the history"));
  });

  it("keeps the link of a fork's first boundary, whose preserved messages come after it", async () => {
    // A fork starts at the boundary; the kept messages follow the summary.
    await transcript([
      boundary("b1", "missing", {
        preservedSegment: { headUuid: "h1", anchorUuid: "s1", tailUuid: "t1" },
        preservedMessages: {
          anchorUuid: "s1",
          uuids: ["h1", "t1"],
          allUuids: ["h1", "t1", "missing"],
        },
      }),
      { ...summary("s1"), parentUuid: "b1" },
      { ...assistant("h1", "Kept head"), parentUuid: "s1" },
      { ...assistant("t1", "Kept tail"), parentUuid: "h1" },
      { ...user("u2", "next"), parentUuid: "t1" },
      { ...assistant("a2", "Next"), parentUuid: "u2" },
      boundary("b2", "a2"),
      { ...summary("s2"), parentUuid: "b2" },
      { ...user("u3", "identify yourself"), parentUuid: "s2" },
    ]);
    const chain = await getSessionMessages(sessionId);
    const log = vi.fn();
    const error = vi.fn();

    expect(texts(await readHistoryAcrossCompactions(sessionId, chain, { log, error }))).toEqual([
      "Summary s1",
      "Kept head",
      "Kept tail",
      "next",
      "Next",
      "Summary s2",
      "identify yourself",
    ]);
    expect(log).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  it("returns the chain of a session without a compaction as it is", async () => {
    await transcript([user("u1", "hi"), assistant("a1", "Hello")]);

    const chain = await getSessionMessages(sessionId);
    expect(await readHistoryAcrossCompactions(sessionId, chain)).toBe(chain);
  });

  it("ends at the last message of the chain it was given", async () => {
    await transcript([
      user("u1", "hi"),
      assistant("a1", "Hello"),
      boundary("b1", "a1"),
      summary("s1"),
      user("u2", "identify yourself"),
    ]);
    const chain = await getSessionMessages(sessionId);
    // Claude Code appends a response after the first read.
    await transcript([
      user("u1", "hi"),
      assistant("a1", "Hello"),
      boundary("b1", "a1"),
      summary("s1"),
      user("u2", "identify yourself"),
      assistant("a2", "Claude"),
    ]);

    expect(texts(await readHistoryAcrossCompactions(sessionId, chain))).toEqual([
      "hi",
      "Hello",
      "Summary s1",
      "identify yourself",
    ]);
  });

  it.each([
    ["the transcript is gone", async () => rm(configDir, { recursive: true, force: true })],
    [
      "the transcript no longer has the last message",
      () =>
        transcript([
          user("u1", "hi"),
          assistant("a1", "Hello"),
          boundary("b1", "a1"),
          summary("s1"),
          user("u9", "other"),
        ]),
    ],
  ])("returns the chain and logs when %s", async (_case, change) => {
    await transcript([
      user("u1", "hi"),
      assistant("a1", "Hello"),
      boundary("b1", "a1"),
      summary("s1"),
      user("u2", "identify yourself"),
    ]);
    const chain = await getSessionMessages(sessionId);
    await change();
    const error = vi.fn();

    expect(await readHistoryAcrossCompactions(sessionId, chain, { log: () => {}, error })).toBe(
      chain,
    );
    expect(error).toHaveBeenCalledOnce();
  });

  it("reads the transcript in the project directory it is given", async () => {
    await transcript(
      [
        user("u1", "elsewhere"),
        assistant("a1", "Elsewhere"),
        boundary("b1", "a1"),
        summary("s1"),
        user("u2", "identify yourself"),
      ],
      "-a-other",
    );
    await transcript(
      [
        user("u1", "hi"),
        assistant("a1", "Hello"),
        boundary("b1", "a1"),
        summary("s1"),
        user("u2", "identify yourself"),
      ],
      "-z-workspace",
    );
    const chain = await getSessionMessages(sessionId, { dir: "/z/workspace" });

    expect(
      texts(await readHistoryAcrossCompactions(sessionId, chain, undefined, "/z/workspace")),
    ).toEqual(["hi", "Hello", "Summary s1", "identify yourself"]);
  });
});
