import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const RELEASE_REPOSITORY = "Shawdown/claude-agent-acp-plus";
const PACKAGE_NAME = "@agentclientprotocol/claude-agent-acp";
const CHECK_DELAY_MS = 30_000;
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
const STALE_INSTALL_MS = 30 * 60 * 1000;
const KEPT_VERSION_COUNT = 2;

type ParsedVersion = [number, number, number, number];

export function parsePlusVersion(version: string): ParsedVersion | undefined {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-plus\.(\d+))?$/.exec(version.trim());
  if (!match) {
    return undefined;
  }
  return [Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4] ?? 0)];
}

export function comparePlusVersions(left: ParsedVersion, right: ParsedVersion): number {
  for (let index = 0; index < left.length; index++) {
    const difference = left[index]! - right[index]!;
    if (difference !== 0) {
      return difference;
    }
  }
  return 0;
}

export function isSelfUpdateEnabled(env: typeof process.env = process.env): boolean {
  const setting = env.CLAUDE_AGENT_ACP_PLUS_AUTO_UPDATE?.trim().toLowerCase();
  return setting !== "0" && setting !== "false" && setting !== "off";
}

export function selfUpdateRoot(env: typeof process.env = process.env): string {
  if (process.platform === "win32") {
    return path.join(
      env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local"),
      "claude-agent-acp-plus",
    );
  }
  return path.join(
    env.XDG_DATA_HOME ?? path.join(os.homedir(), ".local", "share"),
    "claude-agent-acp-plus",
  );
}

function versionsDirectory(root: string): string {
  return path.join(root, "versions");
}

function entryPoint(versionDirectory: string): string {
  return path.join(
    versionDirectory,
    "node_modules",
    ...PACKAGE_NAME.split("/"),
    "dist",
    "index.js",
  );
}

export async function installedVersions(
  root: string,
): Promise<{ version: string; directory: string }[]> {
  let names: string[];
  try {
    names = await fs.readdir(versionsDirectory(root));
  } catch {
    return [];
  }
  return names
    .map((name) => ({ name, parsed: parsePlusVersion(name) }))
    .filter(
      (entry): entry is { name: string; parsed: ParsedVersion } =>
        entry.parsed !== undefined &&
        existsSync(entryPoint(path.join(versionsDirectory(root), entry.name))),
    )
    .sort((left, right) => comparePlusVersions(right.parsed, left.parsed))
    .map((entry) => ({
      version: entry.name,
      directory: path.join(versionsDirectory(root), entry.name),
    }));
}

export async function runNewerInstalledVersion(currentVersion: string): Promise<boolean> {
  if (!isSelfUpdateEnabled()) {
    return false;
  }
  const current = parsePlusVersion(currentVersion);
  if (!current) {
    return false;
  }
  const [newest] = await installedVersions(selfUpdateRoot());
  const newestParsed = newest && parsePlusVersion(newest.version);
  if (!newest || !newestParsed || comparePlusVersions(newestParsed, current) <= 0) {
    return false;
  }
  await import(pathToFileURL(entryPoint(newest.directory)).href);
  return true;
}

async function latestReleaseTag(): Promise<string> {
  const { stdout } = await execFileAsync(
    "gh",
    ["release", "view", "--repo", RELEASE_REPOSITORY, "--json", "tagName", "--jq", ".tagName"],
    { windowsHide: true },
  );
  return stdout.trim();
}

async function runNpm(args: string[]): Promise<void> {
  if (process.platform === "win32") {
    await execFileAsync(
      "npm",
      args.map((argument) => `"${argument}"`),
      {
        shell: true,
        windowsHide: true,
      },
    );
  } else {
    await execFileAsync("npm", args);
  }
}

async function claimInstallDirectory(directory: string): Promise<boolean> {
  try {
    await fs.mkdir(directory, { recursive: false });
    return true;
  } catch (error) {
    if ((error as { code?: string }).code !== "EEXIST") {
      throw error;
    }
  }
  const stats = await fs.stat(directory);
  if (Date.now() - stats.mtimeMs < STALE_INSTALL_MS) {
    return false;
  }
  await fs.rm(directory, { recursive: true, force: true });
  await fs.mkdir(directory, { recursive: false });
  return true;
}

async function installRelease(root: string, tag: string, version: string): Promise<void> {
  const versions = versionsDirectory(root);
  await fs.mkdir(versions, { recursive: true });
  const stagingDirectory = path.join(versions, `${version}.installing`);
  if (!(await claimInstallDirectory(stagingDirectory))) {
    return;
  }
  try {
    const downloadDirectory = path.join(stagingDirectory, "download");
    await fs.mkdir(downloadDirectory);
    await execFileAsync(
      "gh",
      [
        "release",
        "download",
        tag,
        "--repo",
        RELEASE_REPOSITORY,
        "--pattern",
        "*.tgz",
        "--dir",
        downloadDirectory,
      ],
      { windowsHide: true },
    );
    const [packageFile] = (await fs.readdir(downloadDirectory)).filter((name) =>
      name.endsWith(".tgz"),
    );
    if (!packageFile) {
      throw new Error(`release ${tag} has no .tgz package`);
    }
    await runNpm([
      "install",
      "--prefix",
      stagingDirectory,
      "--omit=dev",
      "--no-audit",
      "--no-fund",
      path.join(downloadDirectory, packageFile),
    ]);
    await fs.rm(downloadDirectory, { recursive: true, force: true });
    await fs.rename(stagingDirectory, path.join(versions, version));
  } catch (error) {
    await fs.rm(stagingDirectory, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

async function removeOldVersions(root: string): Promise<void> {
  const versions = await installedVersions(root);
  for (const { directory } of versions.slice(KEPT_VERSION_COUNT)) {
    await fs.rm(directory, { recursive: true, force: true }).catch((error) => {
      console.error(`[self-update] could not remove ${directory}:`, error);
    });
  }
}

export async function checkForUpdate(currentVersion: string): Promise<void> {
  const current = parsePlusVersion(currentVersion);
  if (!current) {
    return;
  }
  const root = selfUpdateRoot();
  await removeOldVersions(root);

  const tag = await latestReleaseTag();
  const latest = parsePlusVersion(tag);
  if (!latest || comparePlusVersions(latest, current) <= 0) {
    return;
  }
  const version = tag.replace(/^v/, "");
  if (existsSync(entryPoint(path.join(versionsDirectory(root), version)))) {
    return;
  }
  console.error(`[self-update] installing ${version}; it is used from the next adapter start`);
  await installRelease(root, tag, version);
  console.error(`[self-update] installed ${version}`);
}

export function startSelfUpdates(currentVersion: string): void {
  if (!isSelfUpdateEnabled()) {
    return;
  }
  const check = () => {
    checkForUpdate(currentVersion).catch((error) => {
      console.error("[self-update] update check failed:", error);
    });
  };
  setTimeout(check, CHECK_DELAY_MS).unref();
  setInterval(check, CHECK_INTERVAL_MS).unref();
}
