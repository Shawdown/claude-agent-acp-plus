import { readFile } from "node:fs/promises";
import { RequestError } from "@agentclientprotocol/sdk/unstable";

/** `_meta` key of a `tool_call_update` that carries the state of the
 *  background task the tool call started, such as a Bash command run with
 *  `run_in_background`. A client lists these tasks, counts the running ones,
 *  and badges the tool call. */
export const BACKGROUND_TASK_META_KEY = "claudeCodePlus/backgroundTask";

/** `_meta` key of the first `agent_message_chunk` of a reply that Claude Code
 *  started on its own because background tasks ended, such as "the candidate
 *  search finished". It names those tasks, so a client can link the reply to
 *  them. */
export const BACKGROUND_TASK_REPLY_META_KEY = "claudeCodePlus/backgroundTaskReply";

export const STOP_BACKGROUND_TASK_METHOD = "_claudeCodePlus/stopBackgroundTask";
export const BACKGROUND_TASK_OUTPUT_METHOD = "_claudeCodePlus/backgroundTaskOutput";

/** How a background task stands. `ended` means it left Claude Code's list of
 *  live background tasks without a `task_notification` or terminal
 *  `task_updated` saying how it ended. */
export type BackgroundTaskStatus = "running" | "completed" | "failed" | "stopped" | "ended";

export type BackgroundTaskState = {
  taskId: string;
  toolCallId: string;
  taskType?: string;
  /** Short name, such as the Bash tool's `description` input. */
  description?: string;
  /** The full command of a shell task. */
  command?: string;
  status: BackgroundTaskStatus;
  /** Milliseconds since the epoch. */
  startedAt: number;
  endedAt?: number;
  /** `task_notification.summary`, such as `Background command "npm test"
   *  completed (exit code 0)`. */
  summary?: string;
  /** Set when the client stopped the task with `STOP_BACKGROUND_TASK_METHOD`. */
  stoppedByClient?: boolean;
};

export type BackgroundTaskStopRequest = { sessionId: string; taskId: string };
export type BackgroundTaskStopResponse = { stopped: boolean };
export type BackgroundTaskOutputRequest = { sessionId: string; taskId: string };
export type BackgroundTaskOutputResponse = { output: string; truncated: boolean };

const OUTPUT_TAIL_BYTES = 8 * 1024;

export const PROCESS_ENDED_SUMMARY = "Ended with the Claude Code process that ran it.";

type TaskStart = {
  taskId: string;
  toolCallId: string;
  taskType?: string;
  description?: string;
  command?: string;
  startedAt: number;
};

/**
 * The background tasks of one session, as the client is told about them.
 *
 * `task_started` is recorded for every task with a tool call, because a
 * foreground task can move to the background later (a `task_updated` patch
 * with `is_backgrounded: true`); only then does the client hear of it. Each
 * method returns the state to publish on the task's tool call, or undefined
 * when nothing changed for the client.
 */
export class BackgroundTaskDisplay {
  private readonly starts = new Map<string, TaskStart>();
  private readonly tasks = new Map<string, BackgroundTaskState>();
  private readonly outputFiles = new Map<string, string>();
  private readonly seenInLevel = new Set<string>();
  private readonly stopRequested = new Set<string>();
  /** Tasks that ended while no turn ran. Claude Code wakes up for their
   *  notifications, and its next reply is about them. */
  private endedWhileIdle: BackgroundTaskState[] = [];

  constructor(private readonly now: () => number = Date.now) {}

  taskStarted(start: Omit<TaskStart, "startedAt">, backgrounded: boolean) {
    if (!this.starts.has(start.taskId)) {
      this.starts.set(start.taskId, { ...start, startedAt: this.now() });
    }
    return backgrounded ? this.taskBackgrounded(start.taskId) : undefined;
  }

  /** The task moved to the background, or a tool result showed that it runs
   *  there. `details` fills in what `task_started` did not say. */
  taskBackgrounded(
    taskId: string,
    details: Partial<Omit<TaskStart, "taskId" | "startedAt">> & { outputFile?: string } = {},
  ): BackgroundTaskState | undefined {
    if (details.outputFile) this.outputFiles.set(taskId, details.outputFile);
    if (this.tasks.has(taskId)) return undefined;
    const start = this.starts.get(taskId);
    const toolCallId = start?.toolCallId ?? details.toolCallId;
    if (!toolCallId) return undefined;
    const state: BackgroundTaskState = {
      taskId,
      toolCallId,
      status: "running",
      startedAt: start?.startedAt ?? this.now(),
    };
    const taskType = start?.taskType ?? details.taskType;
    const description = start?.description ?? details.description;
    const command = start?.command ?? details.command;
    if (taskType !== undefined) state.taskType = taskType;
    if (description !== undefined) state.description = description;
    if (command !== undefined) state.command = command;
    this.tasks.set(taskId, state);
    return { ...state };
  }

  /** The task ended. A terminal `task_updated` patch and a `task_notification`
   *  both report the end, in either order; the second only adds its summary. */
  taskEnded(
    taskId: string,
    status: Exclude<BackgroundTaskStatus, "running">,
    details: { summary?: string; outputFile?: string; turnRunning: boolean },
  ): BackgroundTaskState | undefined {
    this.starts.delete(taskId);
    if (details.outputFile) this.outputFiles.set(taskId, details.outputFile);
    const state = this.tasks.get(taskId);
    if (!state) return undefined;
    if (state.status !== "running") {
      if (!details.summary || state.summary === details.summary) return undefined;
      state.summary = details.summary;
      return { ...state };
    }
    state.status = status === "failed" && this.stopRequested.has(taskId) ? "stopped" : status;
    state.endedAt = this.now();
    if (details.summary) state.summary = details.summary;
    if (this.stopRequested.delete(taskId)) state.stoppedByClient = true;
    this.seenInLevel.delete(taskId);
    if (!details.turnRunning) this.endedWhileIdle.push(state);
    return { ...state };
  }

  /** `background_tasks_changed`: the full set of live background tasks. A task
   *  that was in an earlier set and is missing now has ended, even when its
   *  `task_notification` was lost. A task never seen in a set is left alone:
   *  the order of the set against `task_started` is not guaranteed. */
  liveTasksChanged(liveTaskIds: ReadonlySet<string>, turnRunning: boolean) {
    const ended: BackgroundTaskState[] = [];
    for (const state of this.tasks.values()) {
      if (state.status !== "running") continue;
      if (liveTaskIds.has(state.taskId)) {
        this.seenInLevel.add(state.taskId);
      } else if (this.seenInLevel.has(state.taskId)) {
        const update = this.taskEnded(state.taskId, "ended", { turnRunning });
        if (update) ended.push(update);
      }
    }
    return ended;
  }

  /** The Claude Code process of the session is gone, as after a rewind or a
   *  session restart. Its running tasks can no longer report their end or be
   *  stopped, and the next process does not know them. */
  processEnded(): BackgroundTaskState[] {
    const ended: BackgroundTaskState[] = [];
    for (const state of this.tasks.values()) {
      if (state.status !== "running") continue;
      const update = this.taskEnded(state.taskId, "ended", {
        summary: PROCESS_ENDED_SUMMARY,
        // No reply of this process follows, so none names the task.
        turnRunning: true,
      });
      if (update) ended.push(update);
    }
    return ended;
  }

  isRunning(taskId: string): boolean {
    return this.tasks.get(taskId)?.status === "running";
  }

  noteStopRequested(taskId: string) {
    this.stopRequested.add(taskId);
  }

  forgetStopRequest(taskId: string) {
    this.stopRequested.delete(taskId);
  }

  /** A turn the user started answers its own prompt, not the tasks that ended
   *  before it. */
  userTurnStarted() {
    this.endedWhileIdle = [];
  }

  /** The tasks that the reply starting now is about: those that ended while
   *  no turn ran. Each is named by one reply only. */
  takeReplyTasks(): BackgroundTaskState[] {
    const tasks = this.endedWhileIdle;
    this.endedWhileIdle = [];
    return tasks;
  }

  /** The last 8 KiB of the task's output file, for a task whose output Claude
   *  Code cannot read back (see `readOutput` in acp-agent). */
  async outputFileTail(taskId: string): Promise<BackgroundTaskOutputResponse | undefined> {
    // A subagent's output file is its JSONL transcript, not readable output.
    if (this.tasks.get(taskId)?.taskType === "local_agent") return undefined;
    const path = this.outputFiles.get(taskId);
    if (!path) return undefined;
    const contents = await readFile(path);
    const truncated = contents.length > OUTPUT_TAIL_BYTES;
    const tail = truncated ? contents.subarray(contents.length - OUTPUT_TAIL_BYTES) : contents;
    return { output: tail.toString("utf8"), truncated };
  }
}

export function backgroundTaskReplyMeta(tasks: readonly BackgroundTaskState[]) {
  return {
    [BACKGROUND_TASK_REPLY_META_KEY]: {
      tasks: tasks.map((task) => ({ taskId: task.taskId, toolCallId: task.toolCallId })),
    },
  };
}

function parseTaskRequest(params: unknown, method: string): { sessionId: string; taskId: string } {
  const record = (params ?? {}) as Partial<BackgroundTaskStopRequest>;
  if (typeof record.sessionId !== "string" || typeof record.taskId !== "string") {
    throw RequestError.invalidParams(params, `${method} requires sessionId and taskId`);
  }
  return { sessionId: record.sessionId, taskId: record.taskId };
}

export function parseBackgroundTaskStopRequest(params: unknown): BackgroundTaskStopRequest {
  return parseTaskRequest(params, STOP_BACKGROUND_TASK_METHOD);
}

export function parseBackgroundTaskOutputRequest(params: unknown): BackgroundTaskOutputRequest {
  return parseTaskRequest(params, BACKGROUND_TASK_OUTPUT_METHOD);
}
