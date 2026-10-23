import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  comparePlusVersions,
  installedVersions,
  isSelfUpdateEnabled,
  parsePlusVersion,
} from "../self-update.js";

describe("parsePlusVersion", () => {
  it("parses fork versions with and without a tag prefix", () => {
    expect(parsePlusVersion("0.94.0-plus.8")).toEqual([0, 94, 0, 8]);
    expect(parsePlusVersion("v0.94.0-plus.12")).toEqual([0, 94, 0, 12]);
    expect(parsePlusVersion("0.95.1")).toEqual([0, 95, 1, 0]);
  });

  it("rejects other versions", () => {
    expect(parsePlusVersion("0.94.0-preview.3")).toBeUndefined();
    expect(parsePlusVersion("0.94.0.installing")).toBeUndefined();
    expect(parsePlusVersion("latest")).toBeUndefined();
  });
});

describe("comparePlusVersions", () => {
  const compare = (left: string, right: string) =>
    Math.sign(comparePlusVersions(parsePlusVersion(left)!, parsePlusVersion(right)!));

  it("orders plus releases numerically", () => {
    expect(compare("0.94.0-plus.10", "0.94.0-plus.9")).toBe(1);
    expect(compare("0.94.0-plus.8", "0.94.0-plus.8")).toBe(0);
    expect(compare("0.94.0-plus.8", "0.95.0-plus.1")).toBe(-1);
    expect(compare("0.94.0", "0.94.0-plus.1")).toBe(-1);
  });
});

describe("isSelfUpdateEnabled", () => {
  it("is on unless turned off", () => {
    expect(isSelfUpdateEnabled({})).toBe(true);
    expect(isSelfUpdateEnabled({ CLAUDE_AGENT_ACP_PLUS_AUTO_UPDATE: "1" })).toBe(true);
    expect(isSelfUpdateEnabled({ CLAUDE_AGENT_ACP_PLUS_AUTO_UPDATE: "0" })).toBe(false);
    expect(isSelfUpdateEnabled({ CLAUDE_AGENT_ACP_PLUS_AUTO_UPDATE: "false" })).toBe(false);
  });
});

describe("installedVersions", () => {
  let root: string;

  const install = (version: string, withEntryPoint = true) => {
    const directory = path.join(root, "versions", version);
    const distDirectory = path.join(
      directory,
      "node_modules",
      "@agentclientprotocol",
      "claude-agent-acp",
      "dist",
    );
    fs.mkdirSync(distDirectory, { recursive: true });
    if (withEntryPoint) {
      fs.writeFileSync(path.join(distDirectory, "index.js"), "");
    }
  };

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "self-update-test-"));
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("is empty when nothing was installed", async () => {
    expect(await installedVersions(root)).toEqual([]);
  });

  it("lists complete installs newest first", async () => {
    install("0.94.0-plus.9");
    install("0.94.0-plus.10");
    install("0.94.0-plus.11", false);
    install("0.94.0-plus.12.installing");

    const versions = await installedVersions(root);

    expect(versions.map((entry) => entry.version)).toEqual(["0.94.0-plus.10", "0.94.0-plus.9"]);
    expect(versions[0]!.directory).toBe(path.join(root, "versions", "0.94.0-plus.10"));
  });
});
