import { describe, it, expect, vi } from "vitest";
import type { AcpClient } from "../../acp-client.js";
import { parsePluginCommand, runPluginCommand, type CliRunner } from "../../plugin-command.js";
import { ClaudeAcpAgent } from "../../v1/acp-agent.js";
import { mockSessionState } from "./session-doubles.js";

async function* openStream(): AsyncGenerator<never> {
  await new Promise<never>(() => {});
  yield* [];
}

const reloadResponse = (count: number) => ({
  commands: [],
  agents: [],
  plugins: Array.from({ length: count }, (_, i) => ({ name: `p${i}`, path: `/p${i}` })),
  mcpServers: [],
  error_count: 0,
});

function runner(results: Record<string, { code?: number; stdout?: string; stderr?: string }>) {
  const calls: string[][] = [];
  const run: CliRunner = async (args) => {
    calls.push(args);
    const key = Object.keys(results).find((prefix) => args.join(" ").startsWith(prefix));
    const result = key ? results[key] : { code: 1, stderr: "unexpected" };
    return { code: result.code ?? 0, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
  };
  return { run, calls };
}

const options = (run: CliRunner, query?: { reloadPlugins: ReturnType<typeof vi.fn> }) => ({
  run,
  cwd: "/work",
  query: query as never,
  signal: new AbortController().signal,
  logError: () => {},
});

describe("parsePluginCommand", () => {
  it("parses list forms and aliases", () => {
    expect(parsePluginCommand("/plugin")).toEqual({ action: "list" });
    expect(parsePluginCommand("/plugins")).toEqual({ action: "list" });
    expect(parsePluginCommand("  /plugin list ")).toEqual({ action: "list" });
  });

  it("ignores other commands and prose", () => {
    expect(parsePluginCommand("/pluginator")).toBeNull();
    expect(parsePluginCommand("please /plugin")).toBeNull();
    expect(parsePluginCommand("/mcp")).toBeNull();
  });

  it("parses mutating actions with arguments", () => {
    expect(parsePluginCommand("/plugin i foo@bar --scope project")).toEqual({
      action: "install",
      args: ["foo@bar", "--scope", "project"],
    });
    expect(parsePluginCommand("/plugin remove foo")).toEqual({
      action: "uninstall",
      args: ["foo"],
    });
  });

  it("requires a plugin name for mutating actions", () => {
    expect(parsePluginCommand("/plugin install")).toMatchObject({ action: "invalid" });
    expect(parsePluginCommand("/plugin install --scope user")).toMatchObject({
      action: "invalid",
    });
  });

  it("parses marketplace subcommands and quoted arguments", () => {
    expect(parsePluginCommand("/plugin marketplace")).toEqual({
      action: "marketplace",
      subcommand: "list",
      args: [],
    });
    expect(parsePluginCommand('/plugin marketplace add "/some path/market"')).toEqual({
      action: "marketplace",
      subcommand: "add",
      args: ["/some path/market"],
    });
    expect(parsePluginCommand("/plugin marketplace frob")).toMatchObject({ action: "invalid" });
  });

  it("parses available with a filter", () => {
    expect(parsePluginCommand("/plugin available git hub")).toEqual({
      action: "available",
      filter: "git hub",
    });
  });

  it("reports unknown actions", () => {
    expect(parsePluginCommand("/plugin frobnicate")).toMatchObject({ action: "invalid" });
  });
});

describe("runPluginCommand", () => {
  it("lists installed plugins as a table", async () => {
    const { run, calls } = runner({
      "plugin list": {
        stdout: JSON.stringify([
          { id: "b@m", version: "1", scope: "user", enabled: false },
          { id: "a@m", version: "2", scope: "project", enabled: true },
        ]),
      },
    });
    const outcome = await runPluginCommand({ action: "list" }, options(run));
    expect(calls).toEqual([["plugin", "list", "--json"]]);
    expect(outcome.markdown).toContain("Installed plugins (2)");
    expect(outcome.markdown.indexOf("a@m")).toBeLessThan(outcome.markdown.indexOf("b@m"));
    expect(outcome.markdown).toContain("| disabled |");
  });

  it("says so when nothing is installed", async () => {
    const { run } = runner({ "plugin list": { stdout: "[]" } });
    const outcome = await runPluginCommand({ action: "list" }, options(run));
    expect(outcome.markdown).toContain("No plugins installed");
  });

  it("lists available plugins that are not installed, filtered", async () => {
    const { run } = runner({
      "plugin list --json --available": {
        stdout: JSON.stringify({
          installed: [{ id: "git@m" }],
          available: [
            { pluginId: "git@m", description: "git" },
            { pluginId: "github@m", description: "GitHub tools" },
            { pluginId: "docs@m", description: "Docs" },
          ],
        }),
      },
    });
    const outcome = await runPluginCommand({ action: "available", filter: "git" }, options(run));
    expect(outcome.markdown).toContain("github@m");
    expect(outcome.markdown).not.toContain("| git@m |");
    expect(outcome.markdown).not.toContain("docs@m");
  });

  it("installs, then reloads plugins into the session", async () => {
    const { run, calls } = runner({
      "plugin install": {
        stdout: JSON.stringify({ outcome: "ok", message: "Successfully installed plugin: x@m" }),
      },
    });
    const reloadPlugins = vi.fn(async () => reloadResponse(3));
    const outcome = await runPluginCommand(
      { action: "install", args: ["x@m"] },
      options(run, { reloadPlugins }),
    );
    expect(calls).toEqual([["plugin", "install", "x@m", "--json"]]);
    expect(reloadPlugins).toHaveBeenCalledOnce();
    expect(outcome.reloaded).toBe(true);
    expect(outcome.markdown).toContain("Successfully installed plugin: x@m");
    expect(outcome.markdown).toContain("3 loaded");
  });

  it("reports a failed action without reloading", async () => {
    const { run } = runner({
      "plugin enable": {
        code: 1,
        stdout: JSON.stringify({ outcome: "failed", message: 'Plugin "nope" not found' }),
      },
    });
    const reloadPlugins = vi.fn(async () => reloadResponse(0));
    const outcome = await runPluginCommand(
      { action: "enable", args: ["nope"] },
      options(run, { reloadPlugins }),
    );
    expect(reloadPlugins).not.toHaveBeenCalled();
    expect(outcome.reloaded).toBe(false);
    expect(outcome.markdown).toContain("**Failed:**");
  });

  it("asks for a terminal install when the marketplace declares a command", async () => {
    const { run } = runner({
      "plugin install": {
        code: 1,
        stdout: JSON.stringify({
          outcome: "failed",
          message: "Confirmation required",
          shownCommand: { sha256: "abc" },
        }),
      },
    });
    const outcome = await runPluginCommand({ action: "install", args: ["x"] }, options(run));
    expect(outcome.markdown).toContain("claude plugin install");
  });

  it("passes marketplace commands through and reloads after a change", async () => {
    const { run, calls } = runner({
      "plugin marketplace add": { stdout: "\u001b[32mAdded marketplace m\u001b[0m\n" },
    });
    const reloadPlugins = vi.fn(async () => reloadResponse(1));
    const outcome = await runPluginCommand(
      { action: "marketplace", subcommand: "add", args: ["owner/repo"] },
      options(run, { reloadPlugins }),
    );
    expect(calls).toEqual([["plugin", "marketplace", "add", "owner/repo"]]);
    expect(outcome.markdown).toContain("Added marketplace m");
    expect(outcome.markdown).not.toContain("\u001b");
    expect(reloadPlugins).toHaveBeenCalledOnce();
  });

  it("explains when the session cannot reload", async () => {
    const { run } = runner({});
    const outcome = await runPluginCommand({ action: "reload" }, options(run));
    expect(outcome.reloaded).toBe(false);
    expect(outcome.markdown).toContain("new thread");
  });
});

describe("ClaudeAcpAgent /plugin and /rc", () => {
  function createAgent(query: Record<string, unknown>) {
    const sessionUpdate = vi.fn(async () => {});
    const client = { sessionUpdate } as unknown as AcpClient;
    const agent = new ClaudeAcpAgent(client, { log: () => {}, error: () => {} });
    agent.sessions["session-1"] = mockSessionState({
      query: Object.assign(openStream(), { supportedCommands: async () => [] }, query),
    });
    return { agent, sessionUpdate };
  }

  const prompt = (text: string) => ({
    sessionId: "session-1",
    prompt: [{ type: "text" as const, text }],
  });

  const updates = (sessionUpdate: ReturnType<typeof vi.fn>) =>
    (sessionUpdate.mock.calls as any[][]).map((call) => call[0].update);

  it("answers /plugin install without a model turn and refreshes commands", async () => {
    const reloadPlugins = vi.fn(async () => reloadResponse(1));
    const { agent, sessionUpdate } = createAgent({ reloadPlugins });
    const { run, calls } = runner({
      "plugin install": { stdout: JSON.stringify({ outcome: "ok", message: "Installed x" }) },
    });
    agent.pluginCliRunner = run;

    const response = await agent.prompt(prompt("/plugin install x@m"));

    expect(response.stopReason).toBe("end_turn");
    expect(calls[0]).toEqual(["plugin", "install", "x@m", "--json"]);
    const sent = updates(sessionUpdate);
    expect(sent.some((u) => u.sessionUpdate === "agent_message_chunk")).toBe(true);
    const commandsUpdate = sent.find((u) => u.sessionUpdate === "available_commands_update");
    expect(commandsUpdate?.availableCommands.map((c: { name: string }) => c.name)).toContain(
      "plugin",
    );
  });

  it("treats /rc as /remote-control", async () => {
    const enableRemoteControl = vi.fn(async () => ({ session_url: "https://claude.ai/code/s" }));
    const { agent, sessionUpdate } = createAgent({ enableRemoteControl });

    await agent.prompt(prompt("/rc"));
    await agent.prompt(prompt("/rc off"));

    expect(enableRemoteControl).toHaveBeenNthCalledWith(1, true, undefined);
    expect(enableRemoteControl).toHaveBeenNthCalledWith(2, false);
    expect(JSON.stringify(sessionUpdate.mock.calls)).toContain("https://claude.ai/code/s");
  });

  it("advertises /plugin and /rc", async () => {
    const { agent } = createAgent({ enableRemoteControl: vi.fn() });
    const names = (await agent.availableCommands("session-1")).map((c) => c.name);
    expect(names).toEqual(expect.arrayContaining(["plugin", "remote-control", "rc"]));
  });
});
