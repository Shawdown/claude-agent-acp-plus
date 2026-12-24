/**
 * The model and effort level that the user last picked in a session. The
 * session keeps them only in memory, so a resume after the adapter or the
 * client restarted would start from the settings: the `model` setting over the
 * transcript's model, and the settings' effort. Both cores record each value
 * they set, and a resumed session starts with the stored ones.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import type { EffortLevel, Options } from "@anthropic-ai/claude-agent-sdk";
import type { Logger } from "./logger.js";
import { claudeConfigDir } from "./paths.js";
import { EFFORT_CONFIG_ID } from "./session-config-ids.js";
import { MODEL_CONFIG_ID } from "./session-model.js";

const CHOICES_FILE = "acp-session-choices.json";

/** The sessions kept, most recently changed last. Older ones are dropped. */
const MAX_SESSIONS = 500;

const REMEMBERED: readonly string[] = [MODEL_CONFIG_ID, EFFORT_CONFIG_ID];

/** The stored picks of a session. An effort of `default` is no pin, so it reads as none. */
export type SessionChoices = { model?: string; effort?: string };

type Store = Record<string, Record<string, unknown>>;

function choicesFile(): string {
  return path.join(claudeConfigDir(), CHOICES_FILE);
}

function readStore(): Store {
  try {
    const parsed = JSON.parse(fs.readFileSync(choicesFile(), "utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Store) : {};
  } catch {
    return {};
  }
}

function writeStore(store: Store): void {
  const file = choicesFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify(store, null, 2)}\n`);
  fs.renameSync(temporary, file);
}

/** The stored picks of the conversation `sessionId`, none for `undefined`. */
export function readSessionChoices(sessionId: string | undefined): SessionChoices {
  if (sessionId === undefined) return {};
  const stored = readStore()[sessionId];
  if (!stored || typeof stored !== "object") return {};
  const model = stored[MODEL_CONFIG_ID];
  const effort = stored[EFFORT_CONFIG_ID];
  return {
    ...(typeof model === "string" ? { model } : {}),
    ...(typeof effort === "string" && effort !== "default" ? { effort } : {}),
  };
}

/**
 * Stores `value`, which the session accepted for `configId`. Only the model
 * and the effort are stored. A failed write is logged: the value is set on the
 * session all the same.
 */
export function rememberSessionChoice(
  sessionId: string,
  configId: string,
  value: string,
  logger: Logger,
): void {
  if (!REMEMBERED.includes(configId)) return;
  try {
    const store = readStore();
    const choices = { ...store[sessionId], [configId]: value };
    delete store[sessionId];
    store[sessionId] = choices;
    const sessions = Object.keys(store);
    for (const stale of sessions.slice(0, Math.max(0, sessions.length - MAX_SESSIONS))) {
      delete store[stale];
    }
    writeStore(store);
  } catch (error) {
    logger.error(`Could not store the ${configId} choice of session ${sessionId}:`, error);
  }
}

/**
 * The client's `_meta.claudeCode.options`, with the stored effort in place of
 * an effort the client did not pass. The query then starts on it, and the
 * session shows it as its pin, as for the client's own `effort`.
 */
export function withSessionChoices(
  options: Options | undefined,
  choices: SessionChoices,
): Options | undefined {
  if (choices.effort === undefined || options?.effort !== undefined) return options;
  return { ...options, effort: choices.effort as EffortLevel };
}
