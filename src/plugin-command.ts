import { execFile } from "node:child_process";
import type { AvailableCommand } from "@agentclientprotocol/sdk/unstable";
import type { Query, SDKControlReloadPluginsResponse } from "@anthropic-ai/claude-agent-sdk";
import { escapeMarkdown } from "./usage-markdown.js";

export const PLUGIN_COMMAND_NAME = "plugin";

export const PLUGIN_AVAILABLE_COMMAND: AvailableCommand = {
  name: PLUGIN_COMMAND_NAME,
  description:
    "Manage Claude Code plugins: list, browse, install, uninstall, enable, disable, update, marketplaces",
  input: {
    hint: "[list | available [filter] | install|uninstall|enable|disable|update <plugin> [--scope user|project|local] | marketplace add|remove|list|update [...] | reload | help]",
  },
};

const PLUGIN_COMMAND_ALIASES = new Set(["/plugin", "/plugins"]);

type MutatingAction = "install" | "uninstall" | "enable" | "disable" | "update";

const ACTION_ALIASES: Record<string, MutatingAction> = {
  install: "install",
  i: "install",
  uninstall: "uninstall",
  remove: "uninstall",
  rm: "uninstall",
  enable: "enable",
  disable: "disable",
  update: "update",
  upgrade: "update",
};

const MARKETPLACE_ACTIONS: Record<string, string> = {
  add: "add",
  remove: "remove",
  rm: "remove",
  list: "list",
  ls: "list",
  update: "update",
};

const AVAILABLE_LIMIT = 50;

export type PluginCommand =
  | { action: "list" }
  | { action: "available"; filter?: string }
  | { action: "help" }
  | { action: "reload" }
  | { action: MutatingAction; args: string[] }
  | { action: "marketplace"; subcommand: string; args: string[] }
  | { action: "invalid"; message: string };

export function parsePluginCommand(text: string): PluginCommand | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith("/plugin")) return null;
  const words = tokenize(trimmed);
  if (!PLUGIN_COMMAND_ALIASES.has(words[0] ?? "")) return null;
  const [rawAction, ...rest] = words.slice(1);
  const action = rawAction?.toLowerCase();
  if (action === undefined || action === "list" || action === "ls") return { action: "list" };
  if (action === "help" || action === "--help" || action === "-h") return { action: "help" };
  if (action === "reload") return { action: "reload" };
  if (action === "available" || action === "browse" || action === "search") {
    const filter = rest.join(" ").trim();
    return filter ? { action: "available", filter } : { action: "available" };
  }
  if (action === "marketplace" || action === "marketplaces" || action === "market") {
    const subcommand = MARKETPLACE_ACTIONS[rest[0]?.toLowerCase() ?? "list"];
    if (!subcommand) {
      return {
        action: "invalid",
        message: `Unknown marketplace action \`${escapeMarkdown(rest[0] ?? "")}\`. Use add, remove, list, or update.`,
      };
    }
    return { action: "marketplace", subcommand, args: rest.slice(1) };
  }
  const mutating = ACTION_ALIASES[action];
  if (mutating) {
    if (positionalArgs(rest).length === 0) {
      return {
        action: "invalid",
        message: `Name a plugin, for example \`/plugin ${mutating} <plugin>@<marketplace>\`.`,
      };
    }
    return { action: mutating, args: rest };
  }
  return {
    action: "invalid",
    message: `Unknown plugin action \`${escapeMarkdown(rawAction ?? "")}\`. Run \`/plugin help\` for the list.`,
  };
}

const FLAGS_WITH_VALUES = new Set([
  "-s",
  "--scope",
  "--config",
  "--marketplace",
  "--registry",
  "--accept-command",
]);

function positionalArgs(args: string[]): string[] {
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (FLAGS_WITH_VALUES.has(arg)) i++;
    else if (!arg.startsWith("-")) positional.push(arg);
  }
  return positional;
}

function tokenize(text: string): string[] {
  const words: string[] = [];
  const pattern = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (const match of text.matchAll(pattern)) {
    words.push(match[1] ?? match[2] ?? match[3] ?? "");
  }
  return words;
}

export type CliResult = { code: number; stdout: string; stderr: string };

export type CliRunner = (args: string[], cwd: string, signal: AbortSignal) => Promise<CliResult>;

const CLI_TIMEOUT_MS = 180_000;

export function createCliRunner(
  cliPath: () => Promise<string>,
  env?: Record<string, string | undefined>,
): CliRunner {
  return async (args, cwd, signal) => {
    const file = await cliPath();
    return new Promise((resolve) => {
      execFile(
        file,
        args,
        {
          cwd,
          env: { ...process.env, ...env },
          signal,
          timeout: CLI_TIMEOUT_MS,
          maxBuffer: 32 * 1024 * 1024,
          windowsHide: true,
        },
        (error, stdout, stderr) => {
          const code = error == null ? 0 : typeof error.code === "number" ? error.code : 1;
          resolve({
            code,
            stdout: String(stdout),
            stderr: String(stderr) || (error && code !== 0 && !stdout ? error.message : ""),
          });
        },
      );
    });
  };
}

export type PluginControlQuery = Pick<Query, "reloadPlugins">;

export type PluginCommandOutcome = { markdown: string; reloaded: boolean };

export async function runPluginCommand(
  command: PluginCommand,
  options: {
    run: CliRunner;
    cwd: string;
    query?: PluginControlQuery;
    signal: AbortSignal;
    logError: (message: string) => void;
  },
): Promise<PluginCommandOutcome> {
  const { run, cwd, query, signal, logError } = options;
  switch (command.action) {
    case "help":
      return { markdown: helpMarkdown(), reloaded: false };
    case "invalid":
      return { markdown: command.message, reloaded: false };
    case "list": {
      const result = await run(["plugin", "list", "--json"], cwd, signal);
      const installed = parseJson<InstalledPlugin[]>(result.stdout);
      if (result.code !== 0 || !Array.isArray(installed)) {
        return { markdown: failureMarkdown("list plugins", result), reloaded: false };
      }
      return { markdown: formatInstalled(installed), reloaded: false };
    }
    case "available": {
      const result = await run(["plugin", "list", "--json", "--available"], cwd, signal);
      const listing = parseJson<{ installed?: InstalledPlugin[]; available?: AvailablePlugin[] }>(
        result.stdout,
      );
      if (result.code !== 0 || !listing || !Array.isArray(listing.available)) {
        return { markdown: failureMarkdown("list available plugins", result), reloaded: false };
      }
      return {
        markdown: formatAvailable(listing.available, listing.installed ?? [], command.filter),
        reloaded: false,
      };
    }
    case "reload": {
      const reload = await reloadPlugins(query, logError);
      return { markdown: reload.markdown, reloaded: reload.ok };
    }
    case "marketplace": {
      const result = await run(
        ["plugin", "marketplace", command.subcommand, ...command.args],
        cwd,
        signal,
      );
      const lines = [cliOutputMarkdown(result)];
      let reloaded = false;
      if (result.code === 0 && command.subcommand !== "list") {
        const reload = await reloadPlugins(query, logError);
        reloaded = reload.ok;
        if (!reload.ok) lines.push(reload.markdown);
      }
      return { markdown: lines.join("\n\n"), reloaded };
    }
    default: {
      const result = await run(["plugin", command.action, ...command.args, "--json"], cwd, signal);
      const outcome = parseLastJsonLine<CliOutcome>(result.stdout);
      const succeeded = result.code === 0 && outcome?.outcome !== "failed";
      const lines: string[] = [];
      if (outcome?.message) {
        lines.push(`${succeeded ? "" : "**Failed:** "}${escapeMarkdown(outcome.message)}`);
      } else {
        lines.push(succeeded ? cliOutputMarkdown(result) : failureMarkdown(command.action, result));
      }
      if (outcome?.shownCommand) {
        lines.push(
          "This plugin installs by running a command declared by its marketplace. Review it and install from a terminal with `claude plugin install` so you can confirm it.",
        );
      }
      let reloaded = false;
      if (succeeded) {
        const reload = await reloadPlugins(query, logError);
        reloaded = reload.ok;
        lines.push(reload.markdown);
      }
      return { markdown: lines.join("\n\n"), reloaded };
    }
  }
}

type InstalledPlugin = {
  id: string;
  version?: string;
  scope?: string;
  enabled?: boolean;
  projectEnabled?: boolean;
};

type AvailablePlugin = {
  pluginId: string;
  name?: string;
  description?: string;
  marketplaceName?: string;
  version?: string;
};

type CliOutcome = {
  outcome?: string;
  message?: string;
  shownCommand?: unknown;
};

async function reloadPlugins(
  query: PluginControlQuery | undefined,
  logError: (message: string) => void,
): Promise<{ ok: boolean; markdown: string }> {
  if (!query || typeof query.reloadPlugins !== "function") {
    return {
      ok: false,
      markdown: "Start a new thread to load the change; this Claude Code cannot reload plugins.",
    };
  }
  let response: SDKControlReloadPluginsResponse;
  try {
    response = await query.reloadPlugins();
  } catch (error) {
    logError(`Failed to reload plugins: ${error}`);
    return {
      ok: false,
      markdown: `Could not reload plugins in this session (${escapeMarkdown(String(error instanceof Error ? error.message : error))}). Start a new thread to load the change.`,
    };
  }
  const count = response.plugins.length;
  const errors = response.error_count > 0 ? `, ${response.error_count} with errors` : "";
  return {
    ok: true,
    markdown: `Reloaded plugins: ${count} loaded${errors}.`,
  };
}

function formatInstalled(installed: InstalledPlugin[]): string {
  if (installed.length === 0) {
    return "No plugins installed. Run `/plugin available` to browse, then `/plugin install <plugin>@<marketplace>`.";
  }
  const rows = installed
    .slice()
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((plugin) => {
      const enabled = plugin.enabled || plugin.projectEnabled ? "enabled" : "disabled";
      return `| ${escapeMarkdown(plugin.id)} | ${escapeMarkdown(plugin.version ?? "")} | ${escapeMarkdown(plugin.scope ?? "")} | ${enabled} |`;
    });
  return [
    `**Installed plugins (${installed.length})**`,
    "",
    "| Plugin | Version | Scope | Status |",
    "| --- | --- | --- | --- |",
    ...rows,
  ].join("\n");
}

function formatAvailable(
  available: AvailablePlugin[],
  installed: InstalledPlugin[],
  filter: string | undefined,
): string {
  const installedIds = new Set(installed.map((plugin) => plugin.id));
  const needle = filter?.toLowerCase();
  const matches = available
    .filter((plugin) => !installedIds.has(plugin.pluginId))
    .filter(
      (plugin) =>
        !needle ||
        plugin.pluginId.toLowerCase().includes(needle) ||
        (plugin.description ?? "").toLowerCase().includes(needle),
    )
    .sort((a, b) => a.pluginId.localeCompare(b.pluginId));
  if (matches.length === 0) {
    return needle
      ? `No available plugins match \`${escapeMarkdown(filter ?? "")}\`.`
      : "No plugins available. Add a marketplace with `/plugin marketplace add <owner/repo>`.";
  }
  const shown = matches.slice(0, AVAILABLE_LIMIT);
  const rows = shown.map(
    (plugin) =>
      `| ${escapeMarkdown(plugin.pluginId)} | ${escapeMarkdown(truncate(plugin.description ?? "", 120))} |`,
  );
  const more =
    matches.length > shown.length
      ? [
          "",
          `Showing ${shown.length} of ${matches.length}. Narrow it with \`/plugin available <filter>\`.`,
        ]
      : [];
  return [
    `**Available plugins (${matches.length})**`,
    "",
    "| Plugin | Description |",
    "| --- | --- |",
    ...rows,
    ...more,
    "",
    "Install one with `/plugin install <plugin>`.",
  ].join("\n");
}

function helpMarkdown(): string {
  return [
    "**/plugin**",
    "",
    "- `/plugin` or `/plugin list`: installed plugins",
    "- `/plugin available [filter]`: plugins you can install from your marketplaces",
    "- `/plugin install <plugin>[@marketplace] [--scope user|project|local]`",
    "- `/plugin uninstall <plugin> [--scope ...]`",
    "- `/plugin enable <plugin>` / `/plugin disable <plugin>`",
    "- `/plugin update <plugin>`",
    "- `/plugin marketplace list|add <owner/repo|url|path>|remove <name>|update [name]`",
    "- `/plugin reload`: reload plugins from disk into this session",
  ].join("\n");
}

function failureMarkdown(what: string, result: CliResult): string {
  const detail = (result.stderr || result.stdout).trim();
  return detail
    ? `**Could not ${what}.**\n\n${codeBlock(stripAnsi(detail))}`
    : `**Could not ${what}** (exit code ${result.code}).`;
}

function cliOutputMarkdown(result: CliResult): string {
  if (result.code !== 0) return failureMarkdown("run the command", result);
  const output = stripAnsi(result.stdout || result.stderr).trim();
  return output ? codeBlock(output) : "Done.";
}

function codeBlock(text: string): string {
  const fence = text.includes("```") ? "````" : "```";
  return `${fence}\n${text}\n${fence}`;
}

function stripAnsi(text: string): string {
  return text.replace(new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[ -/]*[@-~]`, "g"), "");
}

function truncate(text: string, length: number): string {
  return text.length > length ? `${text.slice(0, length - 1)}…` : text;
}

function parseJson<T>(text: string): T | null {
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

function parseLastJsonLine<T>(text: string): T | null {
  const lines = text.trim().split(/\r?\n/).reverse();
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;
    const parsed = parseJson<T>(trimmed);
    if (parsed) return parsed;
  }
  return null;
}
