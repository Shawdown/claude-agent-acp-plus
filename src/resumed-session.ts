import {
  getSessionMessages,
  importSessionToStore,
  type SessionMessage,
  type SessionStore,
  type SessionStoreEntry,
} from "@anthropic-ai/claude-agent-sdk";
import { createReadStream } from "node:fs";
import { access, open, readdir } from "node:fs/promises";
import readline from "node:readline";
import path from "node:path";
import { isCompactSummaryMessage } from "./context-compaction.js";
import { claudeConfigDir } from "./paths.js";
import { SessionTiming } from "./session-timing.js";

/** The size of one backward read of a transcript. */
const TAIL_CHUNK_BYTES = 64 * 1024;

type ResumeLogger = {
  log: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
};

export type ResumedSessionSnapshot = {
  messages?: SessionMessage[];
  model?: string;
};

/** Return the concrete model recorded by the last real assistant response.
 * Claude Code restores a resumed query from this same transcript field.
 * Synthetic assistant records use angle-bracket placeholders and do not
 * describe a model the resumed query can run. */
export function resumedModelFromTranscript(messages: SessionMessage[]): string | undefined {
  for (let index = messages.length - 1; index >= 0; index--) {
    const entry = messages[index];
    if (
      entry?.type !== "assistant" ||
      entry.parent_tool_use_id != null ||
      entry.parent_agent_id != null ||
      !entry.message ||
      typeof entry.message !== "object"
    ) {
      continue;
    }
    const model = concreteModel((entry.message as { model?: unknown }).model);
    if (model) return model;
  }
  return undefined;
}

/** The model name, or undefined for a missing or a synthetic `<…>` model. */
function concreteModel(model: unknown): string | undefined {
  if (typeof model !== "string") return undefined;
  const name = model.trim();
  return name.length > 0 && !/^<[^>]+>$/.test(name) ? name : undefined;
}

/** Read the resume model from the local transcript without starting a Claude
 * control request. This is intentionally on the load critical path. */
export async function readResumedSession(
  sessionId: string,
  logger?: ResumeLogger,
): Promise<ResumedSessionSnapshot> {
  const timing = new SessionTiming(logger, "models", sessionId);
  try {
    // Deliberately search all project directories, matching replaySessionHistory.
    // A client may reopen a session from a worktree or normalized path that is
    // different from the directory under which Claude persisted the transcript.
    const messages = await getSessionMessages(sessionId);
    const model = resumedModelFromTranscript(messages);
    timing.phase("read-transcript", ` messages=${messages.length} model=${model ?? "unknown"}`);
    return { messages, model };
  } catch (error) {
    timing.phase("read-transcript", " outcome=error");
    logger?.error(`Failed to read transcript for resumed session ${sessionId}:`, error);
    return {};
  }
}

/**
 * Read the messages of a session from its first prompt on, given the
 * `getSessionMessages` chain of the session.
 *
 * `getSessionMessages` follows `parentUuid` links. Claude Code writes each
 * `compact_boundary` with `parentUuid: null`, so after a compaction the chain
 * starts at its summary. The boundary keeps the last message before it in
 * `logicalParentUuid`. For a chain that starts at a summary, this links each
 * boundary to that message and reads the transcript through
 * `getSessionMessages` again. For a session compacted twice, the result has
 * both summaries and the messages before, between and after them. The result
 * ends at the last message of `messages`. Any other chain is returned as it
 * is, and so is the chain when the read fails or when its result does not
 * reach that last message (e.g. the transcript changed between the reads).
 *
 * `dir` is the project directory of the first read: both reads then resolve
 * the same transcript file. Without it, all project directories are searched.
 *
 * The preserved-message metadata of each boundary is dropped. With it,
 * `getSessionMessages` moves the messages that a compaction kept to after the
 * summary, and the relinked boundary then leads from them back to the summary:
 * the chain loops and ends there. Without it, the kept messages stay where
 * they were said, before the boundary.
 */
export async function readHistoryAcrossCompactions(
  sessionId: string,
  messages: SessionMessage[],
  logger?: ResumeLogger,
  dir?: string,
): Promise<SessionMessage[]> {
  if (!isCompactSummaryMessage(messages[0])) return messages;
  try {
    const entries = (await loadFullSessionHistory(sessionId, dir)).map(linkCompactBoundary);
    const history = await getSessionMessages(sessionId, {
      dir,
      sessionStore: { append: async () => {}, load: async () => entries },
    });
    const leaf = messages.at(-1)?.uuid;
    const end = history.findIndex((message) => message.uuid === leaf);
    if (end < 0) {
      logger?.error(
        `The history before the last compaction of session ${sessionId} does not reach message ${leaf}: replaying the messages after it`,
      );
      return messages;
    }
    return history.slice(0, end + 1);
  } catch (error) {
    logger?.error(
      `Failed to read the history before the last compaction of session ${sessionId}:`,
      error,
    );
    return messages;
  }
}

/** Every record of a session's transcript, including the inactive branches
 *  and the history before a compaction that `getSessionMessages` leaves out.
 *  Without `dir`, all project directories are searched. */
export async function loadFullSessionHistory(
  sessionId: string,
  dir?: string,
): Promise<SessionStoreEntry[]> {
  const entries: SessionStoreEntry[] = [];
  const store: SessionStore = {
    append: async (_key, batch) => {
      entries.push(...batch);
    },
    load: async () => null,
  };
  await importSessionToStore(sessionId, store, { dir, includeSubagents: false });
  return entries;
}

/** The record unchanged, or a compaction boundary linked to the message before it. */
function linkCompactBoundary(entry: SessionStoreEntry): SessionStoreEntry {
  if (
    entry.type !== "system" ||
    entry.subtype !== "compact_boundary" ||
    typeof entry.logicalParentUuid !== "string"
  ) {
    return entry;
  }
  const compactMetadata: Record<string, unknown> =
    typeof entry.compactMetadata === "object" && entry.compactMetadata !== null
      ? { ...entry.compactMetadata }
      : {};
  delete compactMetadata.preservedSegment;
  delete compactMetadata.preservedMessages;
  return { ...entry, parentUuid: entry.logicalParentUuid, compactMetadata };
}

/** What a resume restores from the end of the local transcript. */
export type ResumedTail = {
  model?: string;
  /** The last permission mode of the main thread. See {@link TailScan}. */
  permissionMode?: string;
  promptCache?: PromptCacheRecord;
  /** The context occupancy of the last real response, unless a compaction followed it. */
  contextUsedTokens?: number;
};

export type PromptCacheRecord = {
  messageId?: string;
  anchorAt?: number;
  ttlSeconds?: number;
  compactedAt?: number;
};

export type PromptCacheUsage = {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  cache_creation?: {
    ephemeral_5m_input_tokens?: number | null;
    ephemeral_1h_input_tokens?: number | null;
  } | null;
};

/** The TTL of the prompt cache a response wrote, from its usage breakdown.
 * This reads 1h before 5m, as the VS Code extension does. */
export function promptCacheTtlSeconds(
  usage: PromptCacheUsage | null | undefined,
): number | undefined {
  const cacheCreation = usage?.cache_creation;
  if ((cacheCreation?.ephemeral_1h_input_tokens ?? 0) > 0) return 60 * 60;
  if ((cacheCreation?.ephemeral_5m_input_tokens ?? 0) > 0) return 5 * 60;
  return undefined;
}

export function hasPromptTokens(usage: PromptCacheUsage | null | undefined): boolean {
  return (
    (usage?.input_tokens ?? 0) +
      (usage?.cache_read_input_tokens ?? 0) +
      (usage?.cache_creation_input_tokens ?? 0) >
    0
  );
}

export function usedPromptCache(usage: PromptCacheUsage | null | undefined): boolean {
  return (usage?.cache_read_input_tokens ?? 0) + (usage?.cache_creation_input_tokens ?? 0) > 0;
}

/**
 * Read the resume model and the permission mode of a session from the end
 * of its local transcript.
 *
 * A resume needs only these values and the last response, not the messages.
 * The transcript file is read backwards until all are known, so the cost does
 * not grow with the length of the session. A session without a local transcript file falls back
 * to {@link readResumedSession} for the model.
 *
 * A caller that already has the model passes `withModel: false`. The read then
 * does not report the model and has no fallback.
 */
export async function readResumedTail(
  sessionId: string,
  logger?: ResumeLogger,
  withModel = true,
): Promise<ResumedTail> {
  const timing = new SessionTiming(logger, "models", sessionId);
  try {
    const filePath = await findTranscript(sessionId);
    if (filePath) {
      const tail = await lastTailRecords(filePath, withModel);
      timing.phase(
        "read-transcript-tail",
        ` model=${tail.model ?? "unknown"} permissionMode=${tail.permissionMode ?? "unknown"}` +
          ` promptCacheAnchor=${tail.promptCache?.anchorAt ? new Date(tail.promptCache.anchorAt).toISOString() : "unknown"}`,
      );
      return tail;
    }
  } catch (error) {
    timing.phase("read-transcript-tail", " outcome=error");
    logger?.error(`Failed to read the transcript tail of resumed session ${sessionId}:`, error);
  }
  return withModel ? { model: (await readResumedSession(sessionId, logger)).model } : {};
}

/** The local transcript of a session in any project directory, as the SDK looks it up. */
export async function findTranscript(sessionId: string): Promise<string | undefined> {
  const projects = path.join(claudeConfigDir(), "projects");
  let directories: string[];
  try {
    directories = await readdir(projects);
  } catch {
    return undefined;
  }
  for (const directory of directories) {
    const candidate = path.join(projects, directory, `${sessionId}.jsonl`);
    try {
      await access(candidate);
      return candidate;
    } catch {
      // Not in this project directory.
    }
  }
  return undefined;
}

/** The `timestamp` of each record of a session transcript, by record `uuid`. */
export async function readTranscriptTimestamps(
  sessionId: string,
  logger?: ResumeLogger,
): Promise<Map<string, string>> {
  const timestamps = new Map<string, string>();
  try {
    const filePath = await findTranscript(sessionId);
    if (!filePath) return timestamps;
    const stream = createReadStream(filePath, { encoding: "utf8" });
    try {
      for await (const line of readline.createInterface({ input: stream, crlfDelay: Infinity })) {
        if (!line.includes('"timestamp"')) continue;
        let record: { uuid?: unknown; timestamp?: unknown };
        try {
          record = JSON.parse(line);
        } catch {
          continue;
        }
        if (typeof record.uuid === "string" && typeof record.timestamp === "string") {
          timestamps.set(record.uuid, record.timestamp);
        }
      }
    } finally {
      stream.destroy();
    }
  } catch (error) {
    logger?.error(`Failed to read the record times of session ${sessionId}:`, error);
  }
  return timestamps;
}

/** The last real assistant record and the last permission mode of the main
 * thread in a JSONL transcript. */
async function lastTailRecords(filePath: string, withModel: boolean): Promise<ResumedTail> {
  const handle = await open(filePath, "r");
  const scan = new TailScan(withModel);
  try {
    let end = (await handle.stat()).size;
    // The bytes of the line whose start is not read yet, in file order.
    let pending: Buffer[] = [];
    while (end > 0) {
      const start = Math.max(0, end - TAIL_CHUNK_BYTES);
      let chunk = Buffer.alloc(end - start);
      await handle.read(chunk, 0, chunk.length, start);
      for (let at = chunk.lastIndexOf(0x0a); at >= 0; at = chunk.lastIndexOf(0x0a)) {
        if (scan.visit(Buffer.concat([chunk.subarray(at + 1), ...pending]))) return scan.tail;
        pending = [];
        chunk = chunk.subarray(0, at);
      }
      pending.unshift(chunk);
      end = start;
    }
    if (!scan.visit(Buffer.concat(pending))) scan.finish();
    return scan.tail;
  } finally {
    await handle.close();
  }
}

type TranscriptRecord = {
  type?: unknown;
  isSidechain?: unknown;
  isCompactSummary?: unknown;
  timestamp?: unknown;
  message?: { id?: unknown; model?: unknown; usage?: PromptCacheUsage | null };
  permissionMode?: unknown;
  origin?: { kind?: unknown };
  attachment?: { type?: unknown };
};

/**
 * Reads the lines of a transcript from the end and keeps what a resume needs.
 *
 * Claude Code records the permission mode on each prompt record of type `user`.
 * The `permission-mode` records of the CLI metadata block are not used: they
 * can disagree with the prompts, and the SDK does not write them.
 * The SDK writes no record when it leaves plan mode through ExitPlanMode.
 * It writes a `plan_mode_exit` attachment only, without the new mode. Thus a
 * `plan` mode before a later plan exit is not the current mode, and the scan
 * gives no mode.
 *
 * The mode search stops at the first mode record or at the last human prompt.
 * Each human prompt of a current Claude Code has the mode, so a prompt without
 * it means that the transcript does not record modes. A compaction does not
 * stop the search: the mode of the prompt before it is still current.
 */
class TailScan {
  readonly tail: ResumedTail = {};
  private modeDone = false;
  private modelDone: boolean;
  private planExited = false;
  private readonly cache = new CacheScan();

  constructor(withModel: boolean) {
    this.modelDone = !withModel;
  }

  /** Visit the previous line. Return true when the scan has all it needs. */
  visit(line: Buffer): boolean {
    let parsed: TranscriptRecord | null | undefined;
    // Most lines have no marker of interest. The check skips their JSON parse.
    const record = (marker: string): TranscriptRecord | undefined => {
      if (line.indexOf(marker) < 0) return undefined;
      if (parsed === undefined) parsed = parseMainThreadRecord(line);
      return parsed ?? undefined;
    };
    if (!this.modelDone) this.visitForModel(record);
    if (!this.modeDone) this.visitForMode(record);
    if (!this.cache.done) {
      const entry = record('"user"') ?? record('"assistant"');
      if (entry) this.cache.visit(entry);
    }
    const done = this.modelDone && this.modeDone && this.cache.done;
    if (done) this.finish();
    return done;
  }

  finish(): void {
    const promptCache = this.cache.record();
    if (promptCache) this.tail.promptCache = promptCache;
    const contextUsedTokens = this.cache.contextUsedTokens();
    if (contextUsedTokens !== undefined) this.tail.contextUsedTokens = contextUsedTokens;
  }

  private visitForModel(record: (marker: string) => TranscriptRecord | undefined): void {
    const entry = record('"assistant"');
    if (entry?.type !== "assistant") return;
    const model = concreteModel(entry.message?.model);
    if (model === undefined) return;
    this.modelDone = true;
    this.tail.model = model;
  }

  private visitForMode(record: (marker: string) => TranscriptRecord | undefined): void {
    const modeEntry = record('"permissionMode"');
    if (
      modeEntry?.type === "user" &&
      typeof modeEntry.permissionMode === "string" &&
      modeEntry.permissionMode.trim() !== ""
    ) {
      const mode = modeEntry.permissionMode.trim();
      this.modeDone = true;
      if (!(this.planExited && mode === "plan")) this.tail.permissionMode = mode;
      return;
    }
    if (record('"plan_mode_exit"')?.attachment?.type === "plan_mode_exit") {
      this.planExited = true;
      return;
    }
    const human = record('"human"');
    if (human?.type === "user" && human.origin?.kind === "human") this.modeDone = true;
  }
}

class CacheScan {
  done = false;
  private compactedAt: number | undefined;
  private messageId: string | undefined;
  private lastFrameSeen = false;
  private firstFrameAt: number | undefined;
  private requestAt: number | undefined;
  private anchorDone = false;
  private ttlDone = false;
  private ttlSeconds: number | undefined;
  private lastFrameTokens: number | undefined;

  visit(entry: TranscriptRecord): void {
    const at = typeof entry.timestamp === "string" ? Date.parse(entry.timestamp) : NaN;
    if (entry.type === "user") {
      if (!this.lastFrameSeen) {
        if (entry.isCompactSummary === true && !Number.isNaN(at)) this.compactedAt ??= at;
      } else if (!this.anchorDone && !Number.isNaN(at)) {
        this.requestAt ??= at;
      }
      return;
    }
    if (entry.type !== "assistant") return;
    const usage = entry.message?.usage;
    if (concreteModel(entry.message?.model) === undefined || !hasPromptTokens(usage)) return;
    const messageId = typeof entry.message?.id === "string" ? entry.message.id : undefined;
    if (!this.lastFrameSeen) {
      this.lastFrameSeen = true;
      this.messageId = messageId;
      this.lastFrameTokens =
        (usage?.input_tokens ?? 0) +
        (usage?.output_tokens ?? 0) +
        (usage?.cache_read_input_tokens ?? 0) +
        (usage?.cache_creation_input_tokens ?? 0);
    } else if (!this.anchorDone && (messageId === undefined || messageId !== this.messageId)) {
      this.anchorDone = true;
    }
    if (!this.anchorDone) {
      if (!Number.isNaN(at)) this.firstFrameAt = at;
      this.requestAt = undefined;
    }
    if (!this.ttlDone) {
      if (!usedPromptCache(usage)) {
        this.ttlDone = true;
      } else {
        this.ttlSeconds = promptCacheTtlSeconds(usage);
        this.ttlDone = this.ttlSeconds !== undefined;
      }
    }
    this.done = this.anchorDone && this.ttlDone;
  }

  /** A compaction after the last frame dropped the history that frame measured. */
  contextUsedTokens(): number | undefined {
    return this.compactedAt === undefined ? this.lastFrameTokens : undefined;
  }

  record(): PromptCacheRecord | undefined {
    if (!this.lastFrameSeen) {
      return this.compactedAt === undefined ? undefined : { compactedAt: this.compactedAt };
    }
    const anchorAt =
      this.requestAt !== undefined &&
      (this.firstFrameAt === undefined || this.requestAt <= this.firstFrameAt)
        ? this.requestAt
        : this.firstFrameAt;
    return {
      ...(this.messageId !== undefined && { messageId: this.messageId }),
      ...(anchorAt !== undefined && { anchorAt }),
      ...(this.ttlSeconds !== undefined && { ttlSeconds: this.ttlSeconds }),
      ...(this.compactedAt !== undefined && { compactedAt: this.compactedAt }),
    };
  }
}

/** The parsed record of one line, or null for a subagent record or a bad line. */
function parseMainThreadRecord(line: Buffer): TranscriptRecord | null {
  let entry: unknown;
  try {
    entry = JSON.parse(line.toString("utf8"));
  } catch {
    return null;
  }
  if (!entry || typeof entry !== "object") return null;
  const record = entry as TranscriptRecord;
  return record.isSidechain === true ? null : record;
}
