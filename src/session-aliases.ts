import * as fs from "node:fs";
import * as path from "node:path";
import { claudeConfigDir } from "./paths.js";

const ALIAS_FILE = "acp-session-aliases.json";

function aliasFile(): string {
  return path.join(claudeConfigDir(), ALIAS_FILE);
}

function readAliases(): Record<string, string> {
  try {
    const parsed = JSON.parse(fs.readFileSync(aliasFile(), "utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, string>)
      : {};
  } catch {
    return {};
  }
}

export function readSessionAlias(acpSessionId: string): string | undefined {
  const alias = readAliases()[acpSessionId];
  return typeof alias === "string" && alias !== acpSessionId ? alias : undefined;
}

export function writeSessionAlias(acpSessionId: string, claudeSessionId: string): void {
  const aliases = readAliases();
  if (claudeSessionId === acpSessionId) {
    delete aliases[acpSessionId];
  } else {
    aliases[acpSessionId] = claudeSessionId;
  }
  const file = aliasFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(aliases, null, 2)}\n`);
  fs.renameSync(temporary, file);
}
