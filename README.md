# Claude Agent ACP Plus

[![Latest release](https://img.shields.io/github/v/release/Shawdown/claude-agent-acp-plus?label=release)](https://github.com/Shawdown/claude-agent-acp-plus/releases/latest)
[![CI](https://github.com/Shawdown/claude-agent-acp-plus/actions/workflows/ci.yml/badge.svg)](https://github.com/Shawdown/claude-agent-acp-plus/actions/workflows/ci.yml)
[![Upstream sync](https://github.com/Shawdown/claude-agent-acp-plus/actions/workflows/upstream-sync.yml/badge.svg)](https://github.com/Shawdown/claude-agent-acp-plus/actions/workflows/upstream-sync.yml)

A fork of [agentclientprotocol/claude-agent-acp](https://github.com/agentclientprotocol/claude-agent-acp), the TypeScript adapter that runs Claude Code (through the Claude Agent SDK) inside Zed and other [Agent Client Protocol](https://agentclientprotocol.com) editors. It closes the gap between Claude Code in an editor and Claude Code in the terminal: the terminal app's conversation, session and plugin commands, plus live plan usage, prompt cache state and background task control.

It is the agent half of a pair. The UI half is [zed-claude-code-plus](https://github.com/Shawdown/zed-claude-code-plus), a Zed fork that renders these additions. They negotiate through capabilities advertised under `_meta.claudeCodePlus`, so each also works with the stock version of the other.

<p>
  <img src="docs/claude-code-plus/plan-usage-and-background-tasks.png" alt="Zed Claude Code Plus composer with the usage tooltip open: context window, cost, session and weekly plan limits with reset times; a background task and a running command with a Run in background link" width="560">
  <br>
  <img src="docs/claude-code-plus/prompt-cache.png" alt="Composer prompt cache indicator with the tooltip: prompt cache warm, about 60 min left" width="560">
</p>

## Highlights

- **Terminal parity:** `/plugin` marketplace management, `/rewind` checkpoints, `/branch`, `/fork`, `/clear`, `/export`, `/diff`, `/tasks`, `/btw`, `/subtask` and more ([full list](#commands-added-by-this-fork)). Claude Code refuses several of these in SDK mode, so the adapter runs them through the SDK control API or the `claude` CLI.
- **Message editing:** a truncate request rewinds the conversation to before any earlier user message ([details](#editing-previous-messages)).
- **Message queue:** a message sent while Claude works is delivered at the next tool boundary instead of interrupting it ([details](#queued-messages)).
- **Usage visibility:** plan usage limits and prompt cache timing sent with each usage update ([details](#plan-usage-limits)).
- **Background work:** move a running Bash, PowerShell or Agent call to the background; tasks are reported to the client and ended with their Claude Code process.
- **Faster start:** new sessions claim a prewarmed Claude Code process.
- **Self-updating:** checks GitHub Releases and installs side by side without touching the running process ([details](#automatic-updates)).

## How the fork is maintained

- **Upstream tracking:** a daily GitHub Actions workflow merges each new upstream release into `main`. `package.json` merges key by key, the lockfile is regenerated and the ACP scenario snapshots are recorded again from the merged code; if the merged result passes CI it is merged automatically, otherwise an issue lists the conflicts or failing checks with the steps to merge by hand.
- **Agent SDK tracking:** the same workflow moves the Claude Agent SDK to its newest release without waiting for upstream, and publishes the result if it passes CI. The SDK bundles Claude Code, whose built-in model list is what the model picker shows, so a new model appears within a day of the SDK that knows it.
- **Tests:** the fork's features are covered by the same Vitest suite as upstream, including ACP scenario tests that drive whole sessions and compare every message sent to the client against golden snapshots.
- **Releases:** bumping `version` in `package.json` builds, tests and publishes a GitHub release ([details](#releasing-a-new-version)).

## Install

Requires Node.js 22 or newer and the GitHub CLI (`gh`), signed in.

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

## Queued messages

The adapter lists `steeredUserMessages` in `agentCapabilities._meta.claudeCodePlus`. A `_session/steering` request whose `_meta.claudeCodePlus.clientUserMessageId` carries an id hands the message to Claude Code without interrupting the running tool, and the adapter reports it back as a `user_message_chunk` with that `messageId` once Claude Code takes it in, at the next tool boundary. The zed-claude-code-plus build of Zed sends a message typed while Claude works this way and keeps it in the queue until that chunk arrives, like the Claude Code extension for VS Code.

Until then the message can be taken back with `_claudeCodePlus/withdrawSteer` (`{ sessionId, clientUserMessageId }`), named in the capability's `withdrawMethod`. It answers `{ withdrawn: true }` when Claude Code dropped the message from its queue, and `{ withdrawn: false }` when Claude Code already took it in, in which case its `user_message_chunk` reports it. Zed uses it to delete or edit a queued message that was already sent.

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
- Client MCP servers, including the ones that the client serves over the ACP connection ([MCP-over-ACP](https://agentclientprotocol.com/rfds/mcp-over-acp), `"type": "acp"`). Where an organization's managed settings (`disableSideloadFlags`) keep them out, a session starts without them and says so in a notice
- An Ultracode session config option, which turns on Claude Code's dynamic workflows for every task. It appears when dynamic workflows are enabled and the model supports ultracode (any model with `xhigh` effort)
- `/mcp` in the chat: the MCP server status as a list. The adapter runs `/mcp reconnect`, `/mcp enable`, and `/mcp disable` through the SDK control API, because Claude Code refuses them in SDK mode. A reconnect of an ACP server that needs authentication starts MCP OAuth through URL elicitation
- `/plugin` (aliases `/plugins`, `/marketplace`) in the chat: the adapter runs `claude plugin …` for install, uninstall, enable, disable, update, and list, and `marketplace add|list|remove|update`, because Claude Code refuses `/plugin` in SDK mode, then reloads the session's plugins. It is not available in remote (`sdk-url`) sessions
- Prompt suggestions: the prompt that Claude Code predicts the user sends next, as ACP's unstable `prompt_suggestions_update`, for a client that advertises `session.promptSuggestions`
- Editing a user message in place: [`session/rewind`](docs/session-rewind.md), ACP's unstable session rewind, for an ACP v2 client that advertises `session.rewind`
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

### Reuse an installed Claude Code with npm

With Node.js 22 or newer and a compatible Claude Code, you can skip the SDK's
Claude Code download. Check `minimumClaudeCodeVersion` in the adapter's
[`package.json`](package.json), then run this in a dedicated directory.

```sh
npm install --omit=optional @agentclientprotocol/claude-agent-acp
```

Run `node_modules/.bin/claude-agent-acp` with `CLAUDE_CODE_EXECUTABLE` set to
the path of your Claude Code executable. To switch back to the SDK's copy,
run `npm install --include=optional` there and unset `CLAUDE_CODE_EXECUTABLE`.

### Standalone executables

Each release attaches archives for Linux (glibc and musl), macOS and Windows, on
x64 and arm64, to its [GitHub release](https://github.com/agentclientprotocol/claude-agent-acp/releases).
They need no Node.js install. Each holds two files: `claude-agent-acp`, and the
Claude CLI (`claude`) it runs. Keep them in the same directory; a symlink to
`claude-agent-acp` elsewhere works. To use a Claude CLI you already have
instead, set `CLAUDE_CODE_EXECUTABLE`. On Alpine, install `libgcc` and
`libstdc++` first.

A CLI named with `CLAUDE_CODE_EXECUTABLE` must be Claude Code 2.1.327 or newer:
the adapter sends a session's MCP servers and settings to Claude Code over
stdin. With an older one, a session that has either does not start.

On Windows, point `CLAUDE_CODE_EXECUTABLE` at `claude.exe` or at the
`claude.cmd` that npm generates for a native Claude Code install. If you use a
custom batch file, set the variable to the path of the executable it launches.

To build one for your machine (needs [Bun](https://bun.sh)) and check it:

```sh
npm run build:binary
npm run smoke:binary            # add `-- --full` to drive a real session; needs a Claude login
```

### ACP v2 (Preview)

The adapter also serves [ACP v2](https://agentclientprotocol.com/protocol/v2/overview), which is in
Preview: a client that asks for protocol version 2 or later in `initialize` gets v2, and every other
client gets v1. v2 is not frozen yet, and this surface changes with it.

`CLAUDE_AGENT_ACP_PROTOCOL` limits the adapter to one version. With `v1`, a client that asks
for v2 is negotiated down to v1. With `v2`, the adapter rejects the `initialize` of a v1 client.
`auto`, the default, serves both.

On v2 the adapter serves the session baseline (`session/new`, `session/list`, `session/resume`
with replay, which `replay_complete` ends, `session/close`, `session/prompt`, `session/cancel`), `session/delete`,
`session/fork`, `session/status`, `session/options` (with initial `configOptions` on `session/new`,
`session/resume` and `session/fork`), `session/set_title`, [`session/rewind`](docs/session-rewind.md), additional directories, config options (the mode is one), plans, notices,
compaction, display terminals for commands, permission requests, elicitation, providers, auth, and
[subagents](docs/subagent-sessions.md). Steering is v1 only for now.

On v2, the `command` of a stdio MCP server must be an absolute path, such as `/usr/local/bin/npx`.
`session/new`, `session/resume` and `session/fork` fail with `-32602` for a relative one, such as
`npx`. A v1 client can still send one.

`session/prompt` takes an `idempotencyKey`: a prompt that a client sends again with the same key
is inserted once, and the retry gets the first `messageId`. The key is known for as long as Claude
Code stores the message, also after a restart. A prompt that Claude Code does not store, such as a
local command, keeps its key until `session/close` or the end of the connection.

The adapter reports token usage as the
[token usage RFD](https://agentclientprotocol.com/rfds/token-usage) describes: a `token_usage`
update per model call, and the total of the session with its subagents as `cumulativeUsage` on the
`usage_update` of a turn's end. A v1 client gets `token_usage` only when it declares
`clientCapabilities.session.tokenUsage`, and `usage` on the `session/prompt` response otherwise. The
calls of a subagent are reported when its run ends, on its own session, or on the root session for a
client without subagent sessions. Claude Code's internal calls, such as compactions and title
generation, count only in `cumulativeUsage`.

A client can [read and follow a stored session](docs/session-read.md) through `_session/read` while a terminal continues writing it.

The adapter announces two kinds of session cursor (`cursor_update`), both for `session/fork`, which
fails with `-32602` for any other `cursorId`:

- Before each user message that follows another entry of the conversation, live and in a replay.
  A fork with its `cursorId` copies the history before that message. On v2, for a client that
  declared `session.rewind`, the cursor also carries `rewind`:
  [`session/rewind`](docs/session-rewind.md) with its `cursorId` removes that message and
  everything after it from the session.
- At the end of the conversation, when a turn ends (on v2 before the `idle` state) and at the end
  of a replay. It is anchored `after` the last entity that the client holds. A fork with its
  `cursorId` copies the history up to that end, also after the session went on. The adapter
  announces none after work that stored nothing, such as a slash command (the last such cursor
  still names the end), after a compaction until the next reply, while the client holds no entity
  of the session, and in a `_session/read`.

A v1 client gets
cursors only when it declares `clientCapabilities.session.cursors`. A v1 replay (`session/load`)
anchors each cursor `before` its replayed user message. A live v1 prompt is not reported to the
client that sent it, so its cursor is anchored `after` the last agent message, thought, tool call or
compaction before it, with the same `cursorId` that a later replay issues. A session that was
resumed without a replay has no such entity, so its live prompts get no cursor until it replays.
When a v1 turn reports no entity (it was cancelled or failed before any output, or it was a slash
command), the next prompt's cursor has the same `after <entity>` anchor as the previous prompt's
cursor, with a different `cursorId`: the client uses the latest.

v2 is served by the v2 agent in `src/v2/`, which runs straight on Claude
Code instead of translating to v1. A v2 client that declares JetBrains AIR
(`_meta.jetbrains.air`) also gets the AIR extensions that ACP v2 does not cover.

### Trusted folders

The adapter starts Claude Code without its workspace trust dialog, as `claude -p` does. A session
applies the settings files of its `cwd` (`.claude/settings.json`, `.claude/settings.local.json`) and
runs the commands that they name, such as hooks and an `apiKeyHelper`. A client that has a trust
step of its own should send session requests only for a folder that the user trusts.

That includes `session/options`, which starts Claude Code in the folder to read its options. For
that start the adapter turns off hooks, MCP servers and the helper commands that the folder's
settings files name (`apiKeyHelper`, `customHeadersHelper`, `proxyAuthHelper`,
`awsCredentialExport`, `awsAuthRefresh`, `gcpAuthRefresh`, `otelHeadersHelper`). The rest of those
files applies, so this is a precaution and not a trust boundary.

## Contribution Policy

This project does not require a Contributor License Agreement (CLA). Instead, contributions are accepted under the following terms:

> By contributing to this project, you agree that your contributions will be licensed under the [Apache License, Version 2.0](https://www.apache.org/licenses/LICENSE-2.0). You affirm that you have the legal right to submit your work, that you are not including code you do not have rights to, and that you understand contributions are made without requiring a Contributor License Agreement (CLA).
