import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  BackgroundTaskDisplay,
  backgroundTaskReplyMeta,
  parseBackgroundTaskStopRequest,
} from "../background-task-display.js";

function display() {
  let time = 1000;
  return new BackgroundTaskDisplay(() => (time += 1000));
}

const bash = {
  taskId: "bash_1",
  toolCallId: "toolu_bash",
  taskType: "local_bash",
  description: "Run tests",
  command: "npm test",
};

describe("BackgroundTaskDisplay", () => {
  it("reports a task started in the background", () => {
    expect(display().taskStarted(bash, true)).toEqual({
      ...bash,
      status: "running",
      startedAt: 2000,
    });
  });

  it("reports a foreground task only once it moves to the background, from its start", () => {
    const tasks = display();
    expect(tasks.taskStarted(bash, false)).toBeUndefined();
    expect(tasks.taskBackgrounded("bash_1")).toEqual({
      ...bash,
      status: "running",
      startedAt: 2000,
    });
    expect(tasks.taskBackgrounded("bash_1")).toBeUndefined();
  });

  it("ignores the end of a task that never ran in the background", () => {
    const tasks = display();
    tasks.taskStarted(bash, false);
    expect(tasks.taskEnded("bash_1", "completed", { turnRunning: true })).toBeUndefined();
    expect(tasks.taskBackgrounded("bash_1")).toBeUndefined();
  });

  it("reports the first end and adds a later summary", () => {
    const tasks = display();
    tasks.taskStarted(bash, true);
    expect(tasks.taskEnded("bash_1", "completed", { turnRunning: true })).toMatchObject({
      status: "completed",
      endedAt: 3000,
    });
    expect(tasks.taskEnded("bash_1", "failed", { summary: "done", turnRunning: true })).toEqual({
      ...bash,
      status: "completed",
      startedAt: 2000,
      endedAt: 3000,
      summary: "done",
    });
    expect(
      tasks.taskEnded("bash_1", "failed", { summary: "done", turnRunning: true }),
    ).toBeUndefined();
  });

  it("marks a task the client stopped", () => {
    const tasks = display();
    tasks.taskStarted(bash, true);
    tasks.noteStopRequested("bash_1");
    expect(tasks.taskEnded("bash_1", "failed", { turnRunning: true })).toMatchObject({
      status: "stopped",
      stoppedByClient: true,
    });
  });

  it("ends a task that left the live set after it was seen there", () => {
    const tasks = display();
    tasks.taskStarted(bash, true);
    expect(tasks.liveTasksChanged(new Set(), true)).toEqual([]);
    expect(tasks.liveTasksChanged(new Set(["bash_1"]), true)).toEqual([]);
    expect(tasks.liveTasksChanged(new Set(), true)).toEqual([
      expect.objectContaining({ taskId: "bash_1", status: "ended" }),
    ]);
    expect(tasks.isRunning("bash_1")).toBe(false);
  });

  it("names the tasks that ended while no turn ran, once, until a user turn starts", () => {
    const tasks = display();
    tasks.taskStarted(bash, true);
    tasks.taskStarted({ ...bash, taskId: "bash_2", toolCallId: "toolu_two" }, true);
    tasks.taskEnded("bash_1", "completed", { turnRunning: false });
    expect(tasks.takeReplyTasks().map((task) => task.taskId)).toEqual(["bash_1"]);
    expect(tasks.takeReplyTasks()).toEqual([]);

    tasks.taskEnded("bash_2", "completed", { turnRunning: false });
    tasks.userTurnStarted();
    expect(tasks.takeReplyTasks()).toEqual([]);
  });

  it("reads the tail of the output file, except for a subagent", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "background-task-"));
    const file = path.join(directory, "bash_1.output");
    await writeFile(file, "x".repeat(9000) + "end");
    const tasks = display();
    tasks.taskStarted(bash, true);
    tasks.taskBackgrounded("bash_1", { outputFile: file });

    const tail = await tasks.outputFileTail("bash_1");
    expect(tail?.truncated).toBe(true);
    expect(tail?.output).toHaveLength(8 * 1024);
    expect(tail?.output.endsWith("end")).toBe(true);

    tasks.taskStarted({ ...bash, taskId: "agent_1", taskType: "local_agent" }, true);
    tasks.taskBackgrounded("agent_1", { outputFile: file });
    await expect(tasks.outputFileTail("agent_1")).resolves.toBeUndefined();
  });
});

describe("background task requests", () => {
  it("builds the reply meta", () => {
    expect(
      backgroundTaskReplyMeta([{ taskId: "bash_1", toolCallId: "toolu_bash" } as never]),
    ).toEqual({
      "claudeCodePlus/backgroundTaskReply": {
        tasks: [{ taskId: "bash_1", toolCallId: "toolu_bash" }],
      },
    });
  });

  it("rejects a request without a task id", () => {
    expect(() => parseBackgroundTaskStopRequest({ sessionId: "s" })).toThrow();
    expect(parseBackgroundTaskStopRequest({ sessionId: "s", taskId: "t" })).toEqual({
      sessionId: "s",
      taskId: "t",
    });
  });
});
