Fork of agentclientprotocol/claude-agent-acp that adds `/plugin`, `/rc`, and the conversation and session commands of the terminal app (`/clear`, `/rewind`, `/branch`, `/fork`, `/export`, `/diff`, `/add-dir`, `/cd`, `/memory`, `/skills`, `/tasks`, `/status`, `/btw`, `/subtask`). The package is attached below as a `.tgz` file.

## What's new in this release

- Based on upstream claude-agent-acp 0.113.0 (was 0.112.0), with Claude Agent SDK 0.3.331. Highlights: Remote Control starts on its own when Claude Code is set to start it, and background tasks are tracked correctly. See the [upstream changelog](https://github.com/agentclientprotocol/claude-agent-acp/blob/main/CHANGELOG.md).
- `/plugin` now runs on upstream's implementation (adds `--json` and `/marketplace`). The fork keeps `/plugin available [filter]` and `/plugin reload`, and still refreshes the command list after each `/plugin` command.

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

To update, run step 1 again; it always installs the latest release. To remove it, run `npm uninstall -g @agentclientprotocol/claude-agent-acp` and delete the `agent_servers` entry.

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
