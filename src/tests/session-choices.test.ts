import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  readSessionChoices,
  rememberSessionChoice,
  withSessionChoices,
} from "../session-choices.js";

const logger = { log: vi.fn(), error: vi.fn() };
const storeFile = () => path.join(process.env.CLAUDE_CONFIG_DIR!, "acp-session-choices.json");

describe("session choices", () => {
  it("stores the model and the effort of a session, and nothing else", () => {
    rememberSessionChoice("s1", "model", "claude-haiku-4-5", logger);
    rememberSessionChoice("s1", "effort", "low", logger);
    rememberSessionChoice("s1", "mode", "plan", logger);
    rememberSessionChoice("s2", "model", "claude-sonnet-4-6", logger);

    expect(readSessionChoices("s1")).toEqual({ model: "claude-haiku-4-5", effort: "low" });
    expect(readSessionChoices("s2")).toEqual({ model: "claude-sonnet-4-6" });
    expect(readSessionChoices("s3")).toEqual({});
    expect(readSessionChoices(undefined)).toEqual({});
    expect(fs.readdirSync(path.dirname(storeFile()))).toEqual(["acp-session-choices.json"]);
  });

  it("reads an effort of default as none", () => {
    rememberSessionChoice("s1", "effort", "high", logger);
    rememberSessionChoice("s1", "effort", "default", logger);
    expect(readSessionChoices("s1")).toEqual({});
  });

  it("keeps the 500 most recently changed sessions", () => {
    const store = Object.fromEntries(
      Array.from({ length: 500 }, (_, i) => [`s${i}`, { model: "claude-haiku-4-5" }]),
    );
    fs.writeFileSync(storeFile(), JSON.stringify(store));
    rememberSessionChoice("s0", "effort", "low", logger);
    rememberSessionChoice("new", "model", "claude-sonnet-4-6", logger);

    expect(readSessionChoices("s1")).toEqual({});
    expect(readSessionChoices("s0")).toEqual({ model: "claude-haiku-4-5", effort: "low" });
    expect(readSessionChoices("new")).toEqual({ model: "claude-sonnet-4-6" });
    expect(Object.keys(JSON.parse(fs.readFileSync(storeFile(), "utf8")))).toHaveLength(500);
  });

  it("reads an unreadable store as empty and replaces it on the next write", () => {
    fs.writeFileSync(storeFile(), "not json");
    expect(readSessionChoices("s1")).toEqual({});
    rememberSessionChoice("s1", "model", "claude-haiku-4-5", logger);
    expect(readSessionChoices("s1")).toEqual({ model: "claude-haiku-4-5" });
  });

  it("logs a write that fails", () => {
    fs.mkdirSync(`${storeFile()}.${process.pid}.tmp`);
    const error = vi.fn();
    rememberSessionChoice("s1", "model", "claude-haiku-4-5", { log: vi.fn(), error });
    expect(error).toHaveBeenCalledWith(
      "Could not store the model choice of session s1:",
      expect.any(Error),
    );
  });

  it.each([
    [{}, undefined, undefined],
    [{ effort: "low" }, undefined, { effort: "low" }],
    [{ effort: "low" }, { effort: "high" as const }, { effort: "high" }],
    [{ effort: "low" }, { model: "x" }, { model: "x", effort: "low" }],
  ])("fills the client's options with %j over %j", (choices, options, expected) => {
    expect(withSessionChoices(options, choices)).toEqual(expected);
  });
});
