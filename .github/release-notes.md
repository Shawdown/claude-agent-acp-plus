Fork of agentclientprotocol/claude-agent-acp that adds `/plugin` and a `/rc` alias for `/remote-control`. The package is attached below as a `.tgz` file.

## Install

Requires Node.js 22 or newer and the GitHub CLI (`gh`) signed in to an account that can read this private repo.

1. Download the package from the latest release:

   ```sh
   gh release download --repo Shawdown/claude-agent-acp-plus --pattern '*.tgz' --clobber
   ```

2. Install it globally:

   ```sh
   npm install -g ./agentclientprotocol-claude-agent-acp-*-plus.*.tgz
   ```

   This puts `claude-agent-acp-plus` on your `PATH`. It also provides `claude-agent-acp`, replacing a global install of the upstream package if you have one. Zed's built-in Claude Agent is installed separately by Zed and is not affected.

3. Add the agent to Zed's `settings.json` (`zed: open settings file`):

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

4. Open the Agent Panel, start a new thread, and pick **Claude Code Plus** from the new-thread menu.

The adapter uses your existing Claude Code login from `~/.claude`. If you aren't signed in, run `claude` once in a terminal and log in, or use the sign-in prompt Zed shows.

To update, download the newer release and run the `npm install -g` command again. To remove it, run `npm uninstall -g @agentclientprotocol/claude-agent-acp` and delete the `agent_servers` entry.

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

Changes made through `/plugin` are applied to the open thread right away, and its slash command list is refreshed. Plugins whose marketplace installs them by running a command must be installed from a terminal with `claude plugin install`, so the command can be reviewed and confirmed.

Remote Control needs a claude.ai subscription login and isn't available when the adapter itself runs inside a cloud session.
