import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { readSessionAlias, writeSessionAlias } from "../session-aliases.js";

describe("session aliases", () => {
  let dir: string;
  let previous: string | undefined;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "aliases-"));
    previous = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = dir;
  });

  afterEach(() => {
    if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("stores, replaces, and clears the Claude session of an ACP session", () => {
    expect(readSessionAlias("acp-1")).toBeUndefined();
    writeSessionAlias("acp-1", "claude-1");
    writeSessionAlias("acp-2", "claude-2");
    expect(readSessionAlias("acp-1")).toBe("claude-1");
    writeSessionAlias("acp-1", "claude-3");
    expect(readSessionAlias("acp-1")).toBe("claude-3");
    writeSessionAlias("acp-1", "acp-1");
    expect(readSessionAlias("acp-1")).toBeUndefined();
    expect(readSessionAlias("acp-2")).toBe("claude-2");
  });

  it("ignores a damaged file", () => {
    fs.writeFileSync(path.join(dir, "acp-session-aliases.json"), "{not json");
    expect(readSessionAlias("acp-1")).toBeUndefined();
    writeSessionAlias("acp-1", "claude-1");
    expect(readSessionAlias("acp-1")).toBe("claude-1");
  });
});
