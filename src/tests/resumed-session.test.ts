import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { SessionMessage } from "@anthropic-ai/claude-agent-sdk";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  promptCacheTtlSeconds,
  readResumedTail,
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

  const record = (model: string, extra: object = {}) => ({
    type: "assistant",
    uuid: crypto.randomUUID(),
    message: { role: "assistant", model, content: [{ type: "text", text: "ok" }] },
    ...extra,
  });
  const userLine = (text: string) => ({ type: "user", message: { role: "user", content: text } });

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
