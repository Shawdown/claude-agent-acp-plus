# Claude Agent ACP Plus

A fork of [agentclientprotocol/claude-agent-acp](https://github.com/agentclientprotocol/claude-agent-acp) that adds `/plugin`, `/rc`, and the conversation and session commands of the terminal app to Claude Code threads in Zed and other ACP clients.

## Install

Requires Node.js 22 or newer and the GitHub CLI (`gh`) signed in to an account that can read this private repo.

1. Install the latest release:

   - **Windows:** download `install-claude-agent-acp-plus.cmd` from the [latest release](https://github.com/Shawdown/claude-agent-acp-plus/releases/latest) and double-click it. It checks for Node.js and `gh`, signs you in to GitHub if needed, and installs the newest version every time it runs.
   - **Any terminal** (PowerShell, cmd, bash, zsh), paste both lines:

     ```sh
     gh release download --repo Shawdown/claude-agent-acp-plus --pattern "*.tgz" --output claude-agent-acp-plus.tgz --clobber
     npm install -g ./claude-agent-acp-plus.tgz
     ```

   This puts `claude-agent-acp-plus` on your `PATH`. It also provides `claude-agent-acp`, replacing a global install of the upstream package if you have one. Zed's built-in Claude Agent is installed separately by Zed and is not affected.

2. Add the agent to Zed's `settings.json` (`zed: open settings file`):

   ```json
   {
     "agent_servers": {
       "Claude Code Plus": {
         "type": "custom",
         "command": "claude-agent-acp-plus",
         "args": [],
         "env": {}
       }
     }
   }
   ```

   If Zed reports that the command can't be found (common when Zed is launched from the macOS Dock and doesn't see your shell `PATH`), use the absolute path printed by `which claude-agent-acp-plus` (`where claude-agent-acp-plus` on Windows) as `command`.

3. Open the Agent Panel, start a new thread, and pick **Claude Code Plus** from the new-thread menu.

The adapter uses your existing Claude Code login from `~/.claude`. If you aren't signed in, run `claude` once in a terminal and log in, or use the sign-in prompt Zed shows.

Updates install automatically (see [Automatic updates](#automatic-updates)); running step 1 again also installs the latest release. To remove it, run `npm uninstall -g @agentclientprotocol/claude-agent-acp` and delete the `agent_servers` entry.

## Commands added by this fork

| Command                                                                               | What it does                                                                                                     |
| ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `/plugin`, `/plugin list`, `/plugins`                                                 | Installed plugins with version, scope, and status                                                                |
| `/plugin available [filter]`                                                          | Plugins you can install from your configured marketplaces                                                        |
| `/plugin install <plugin>[@marketplace] [--scope user\|project\|local]`               | Install a plugin                                                                                                 |
| `/plugin uninstall <plugin> [--scope ...]`                                            | Uninstall a plugin                                                                                               |
| `/plugin enable <plugin>`, `/plugin disable <plugin>`                                 | Turn a plugin on or off                                                                                          |
| `/plugin update <plugin>`                                                             | Update a plugin                                                                                                  |
| `/plugin marketplace list\|add <owner/repo\|url\|path>\|remove <name>\|update [name]` | Manage marketplaces                                                                                              |
| `/plugin reload`                                                                      | Reload plugins from disk into the current thread                                                                 |
| `/plugin help`                                                                        | Command reference                                                                                                |
| `/rc [session name]`, `/rc off`                                                       | Short form of `/remote-control`: continue the thread from claude.ai/code or the Claude mobile app, or disconnect |
| `/clear`                                                                              | Start a fresh conversation in this thread, keeping the model, mode, and settings (aliases `/reset`, `/new`)      |
| `/rewind`                                                                             | List earlier prompts with how much code changed since each                                                       |
| `/rewind <n> [both\|code\|conversation]`                                              | Restore the files and/or the conversation to before prompt `n` (aliases `/undo`, `/checkpoint`)                  |
| `/branch [name]`                                                                      | Save a copy of the conversation at this point and keep going here in another direction                           |
| `/fork [prompt]`                                                                      | Copy the conversation into a new background session (`claude agents`); with a prompt it starts working           |
| `/export [file]`                                                                      | Save the conversation as plain text, to the working directory by default                                         |
| `/diff [path]`                                                                        | Uncommitted changes in the working tree, with untracked files                                                    |
| `/add-dir [path]`                                                                     | Give this thread access to another directory, or list the working directories                                    |
| `/cd <path>`                                                                          | Move this thread to another working directory, keeping the conversation                                          |
| `/memory`, `/memory auto on\|off`                                                     | CLAUDE.md files and auto memory status; toggle auto memory for this thread                                       |
| `/skills [filter]`                                                                    | Available skills with source, state, and token cost                                                              |
| `/tasks`, `/tasks output\|stop <task>`                                                | Background tasks; show a task's latest output or stop it (alias `/bashes`)                                       |
| `/status`                                                                             | Version, model, account, and connectivity                                                                        |
| `/btw <question>`                                                                     | Ask a side question that isn't added to the conversation; `/btw` alone shows the last answer                     |
| `/subtask <task>`                                                                     | Start a forked subagent that inherits the conversation and reports back when done                                |

Changes made through `/plugin` are applied to the open thread right away, and its slash command list is refreshed. Plugins whose marketplace installs them by running a command must be installed from a terminal with `claude plugin install`, so the command can be reviewed and confirmed.

`/clear` and `/rewind` with the conversation restart Claude, but Zed keeps showing the earlier messages in the thread, since an agent can't remove them from Zed's view. `/branch` and `/fork` copies can be opened from Zed's thread history with **Import Threads**, or with `claude --resume <id>` in a terminal. `/fork` needs the workspace to have been trusted once in the terminal app.

Remote Control needs a claude.ai subscription login and isn't available when the adapter itself runs inside a cloud session.

## Editing previous messages

The adapter accepts a truncate request (`_claudeCodePlus/truncate`, advertised under `agentCapabilities._meta.claudeCodePlus`) that rewinds the conversation to just before a given user message. Stock Zed doesn't send it, so its **Edit** button stays disabled for this agent. The [zed-claude-code-plus](https://github.com/Shawdown/zed-claude-code-plus) build of Zed does: editing a message, including one from a reopened thread, restores the files Zed checkpointed and resends the edited prompt from that point.

## Starting a new thread with /clear

The adapter lists `clear`, `reset`, and `new` under `newThreadCommands` in `agentCapabilities._meta.claudeCodePlus`. The zed-claude-code-plus build of Zed handles these commands itself: instead of clearing the current conversation, it opens a new, empty thread for the same agent and switches to it. The previous thread stays in history. Stock Zed ignores the capability and sends `/clear` to the agent as before.

## Plan usage limits

After each turn the adapter asks Claude Code for the subscription's rate limits (at most once every 30 seconds per session) and sends them in `_meta["claudeCodePlus/planUsage"]` of a `usage_update`: the subscription type and, for each limit, its label (Session limit, Weekly · all models, and the per-model weekly limits), its utilization in percent, and its reset time. The zed-claude-code-plus build of Zed shows them under **Plan usage limits** in the context usage tooltip. Accounts without subscription limits, such as API key users, get no update.

## Automatic updates

From 0.94.0-plus.9 on, the running adapter checks the latest release with `gh` 30 seconds after it starts and every 6 hours after that. It installs a newer release next to the global install, under `%LOCALAPPDATA%\claude-agent-acp-plus\versions` on Windows (`$XDG_DATA_HOME/claude-agent-acp-plus/versions`, or `~/.local/share/...`, elsewhere), so the files of the running adapter and its native `claude.exe` are never overwritten. The next time Zed starts the agent, usually after a Zed restart, the global `claude-agent-acp-plus` hands off to the newest installed version. The two newest versions are kept and older ones are deleted.

Update errors, such as `gh` missing or not signed in, are only written to the agent's log; the adapter keeps running the version it has. To turn updates off, set `CLAUDE_AGENT_ACP_PLUS_AUTO_UPDATE` to `0` in the agent's `env` in Zed's settings. That also makes the global install run itself instead of a newer installed version.

## Releasing a new version

Bump `version` in `package.json` (for example to `0.94.0-plus.2`) and push to `main`. The Release workflow builds, tests, packs, and publishes a GitHub release tagged `v<version>` with the `.tgz` attached. It does nothing when a release for that version already exists, and it can also be run by hand from the Actions tab.

---

# ACP adapter for the Claude Agent SDK

[![npm](https://img.shields.io/npm/v/%40agentclientprotocol%2Fclaude-agent-acp)](https://www.npmjs.com/package/@agentclientprotocol/claude-agent-acp)

Use [Claude Agent SDK](https://platform.claude.com/docs/en/agent-sdk/overview#branding-guidelines) from [ACP-compatible](https://agentclientprotocol.com) clients!

This tool implements an ACP agent by using the official [Claude Agent SDK](https://platform.claude.com/docs/en/agent-sdk/overview), supporting:

- Context @-mentions
- Images
- Tool calls (with permission requests)
- Compact file changes through the negotiated [AIR diff patch extension](docs/air-extensions.md#diff-patch)
- Following
- Edit review
- TODO lists
- Nested subagent transcripts
- Interactive (and background) terminals
- Custom [Slash commands](https://docs.anthropic.com/en/docs/claude-code/slash-commands)
- Client MCP servers
- `/mcp` in the chat: the MCP server status as a list. The adapter runs `/mcp reconnect`, `/mcp enable`, and `/mcp disable` through the SDK control API, because Claude Code refuses them in SDK mode. A reconnect of an ACP server that needs authentication starts MCP OAuth through URL elicitation
- Session-scoped long-running goals for AIR through the [goal extension](docs/air-extensions.md#goal) under `_meta.jetbrains.air.goal`
- Structured errors, recovery, and warnings through the opt-in [session failure extension](docs/air-extensions.md#session-failure)
- Concrete model and effort defaults through the opt-in [recommended config value extension](docs/air-extensions.md#recommended-config-values)
- Tool permission presentation, editable choices, and durable effects through the [permission extension](docs/air-extensions.md#permission-presentation)
- One fact per field in every tool call report, as the [ACP tool call contract](docs/air-extensions.md#tool-call-contract) defines
- All AIR extensions, capabilities, and `_meta` keys: [AIR extensions](docs/air-extensions.md)

Learn more about the [Agent Client Protocol](https://agentclientprotocol.com/).

To try changes that have landed on `main` but are not released yet, install from the
`preview` channel — every push to `main` publishes one. See
[`docs/RELEASES.md`](docs/RELEASES.md#preview-releases).

```sh
npm install @agentclientprotocol/claude-agent-acp@preview
```

### Subagent sessions

A client that declares `clientCapabilities.subagents`, other than JetBrains AIR, gets each Agent or
Task subagent as its own child session, following the [subagents RFD](https://github.com/agentclientprotocol/agent-client-protocol/blob/main/docs/rfds/subagents.mdx):

- `subagent_update` on the parent announces the child before any of its traffic, with the
  parent's `title` and `description` for it, and reports its work state: `running`,
  `requires_action` while one of its requests is open (and `running` again when the last one ends,
  unless a cancel withdrew it: the child is stopping then), and `idle` when its work ends, with
  `end_turn` or `cancelled` when the SDK gives the reason. A failure is `idle` with the `error`
  stop reason and the SDK's error text as its `error`. The child keeps its session for every
  delegation to it.
- The prompt of the Agent or Task call that launches the child, and the message of each
  SendMessage call that resumes it, is a `session_message` in the child's transcript. The tool
  call stays a tool call of the session that made it.
- `session/cancel` on the parent interrupts Claude Code, which stops the foreground children that
  the turn waits on. Background children keep running, as the RFD prefers; a client stops one with
  its own `cancel`. Each stopped child reports `idle` with `cancelled` from Claude Code's own
  events, and its open requests are withdrawn. The adapter ends no child at a cancel itself, so a
  child that keeps running keeps its open requests and its open tool calls. To spare background
  children, the adapter declares the SDK option `perTaskStopAffordance`, which a client can turn
  off in `_meta.claudeCode.options`. That option spares background workflows too, which a client
  cannot stop, so the adapter stops them after the interrupt, as Claude Code did without it.
  Background commands keep running after a cancel either way. A tool call of a stopped child that Claude Code reports no
  result for, such as the command it was running, ends in the child's session before the cancelled
  prompt resolves. When Claude Code stops a background child after that, or while no prompt runs,
  the tool call ends right after the child reports `idle`. A child that still runs when Claude Code
  exits is `idle` with no stop reason.
- A child whose parent is not yet known when it ends is not exposed, since the RFD forbids
  guessing its parent.
- A replay restores each child under its live session id, from its own transcript: its prompt and
  each SendMessage message are `session_message`s, and its end is an `idle` before the response.
  A launch without Claude Code's metadata file for the child stays an ordinary tool call of the
  parent, and a notice, for a client that takes notices, says that subagent history is missing.
- After a load or resume, with or without replay, a SendMessage that resumes an agent from before
  it runs that agent in its session from before. Before the agent's traffic, each of its ancestors
  that the client was not told about in this connection is announced, parent before child and
  with no work state, as the RFD requires. An agent whose launch the session's history does not
  record stays unexposed.
- Each running child is announced with the `cancel` capability. `session/cancel` with the child's
  session id stops that child's current work, through the SDK's `Query.stopTask`, and not its
  parent's: Claude Code also stops the foreground children it waits on, and the parent's turn goes
  on. Each stopped child reports `idle` with `cancelled` from Claude Code's own events, and its
  requests that the stop withdraws report no `running` first. A replayed child, which no longer
  runs, gets no capabilities. A client cannot prompt or otherwise change a child.

An [ACP v2](#experimental-acp-v2) client gets the same without declaring anything, since subagents
are part of v2's baseline. Each child also reports its work state as its own `state_update`, right
after the parent's copy.

JetBrains AIR keeps the earlier draft of the RFD (`subagent_spawned`, `subagent_state_update`),
which it enables with `nativeSubagentSessions` in `_meta.jetbrains.air.capabilities`. See
[AIR extensions](docs/air-extensions.md#native-subagent-sessions).

Without either signal, Agent and Task stay ordinary tool calls and child interactions stay on the
root session. Clients that use the historical `_meta["subagent-transcript"]` capability or the
`forwardSubagentText` session option retain the flattened child transcript.

### Experimental ACP v2

The adapter also serves the [draft ACP v2](https://agentclientprotocol.com/protocol/v2/overview):
a client that asks for protocol version 2 or later in `initialize` gets v2, and every other client
gets v1. The draft can still change, and this surface changes with it.

`CLAUDE_AGENT_ACP_PROTOCOL` limits the adapter to one version. With `v1`, a client that asks
for v2 is negotiated down to v1. With `v2`, the adapter rejects the `initialize` of a v1 client.
`auto`, the default, serves both.

On v2 the adapter serves the session baseline (`session/new`, `session/list`, `session/resume`
with replay, `session/close`, `session/prompt`, `session/cancel`), `session/delete`,
`session/fork`, additional directories, config options (the mode is one), plans, notices,
compaction, display terminals for commands, permission requests, elicitation, providers, auth, and
[subagents](#subagent-sessions). Steering and the AIR extensions are v1 only for now.

## Contribution Policy

This project does not require a Contributor License Agreement (CLA). Instead, contributions are accepted under the following terms:

> By contributing to this project, you agree that your contributions will be licensed under the [Apache License, Version 2.0](https://www.apache.org/licenses/LICENSE-2.0). You affirm that you have the legal right to submit your work, that you are not including code you do not have rights to, and that you understand contributions are made without requiring a Contributor License Agreement (CLA).
