# Sessions

Sessions are your past conversations with coding agents, collected from all your computers. You can search them, read them and see what they cost.

Your sessions are private. Other people on the same hub can't read them, and neither can an agent unless you [allow it](mcp.md#choose-what-a-client-can-do).

A computer's sessions belong to the person who added it to Fleet, so only add computers whose sessions should be yours.

## Find a session

Search finds words in messages and tool calls. Use an exact phrase that someone would have written. You can also filter by project, machine, agent and date.

## Read a session

- **Conversation** shows each prompt and reply, with the tool calls between them.
- **Timeline** shows how long each prompt took and what it cost.
- **Sessions** lists the other sessions it started, such as subagents.

From the menu on a session, you can move it to another project or delete it. A deleted session isn't collected again.

## What's collected

| Tool             | Where FleetFrog looks                                                                  |
| ---------------- | -------------------------------------------------------------------------------------- |
| Codex            | `~/.codex`, `CODEX_HOME` and folders such as `~/.codex-work`                           |
| Claude Code      | `~/.claude`, `CLAUDE_CONFIG_DIR` and folders such as `~/.claude-work`                  |
| DeepSeek Harness | `~/.dsh`, `DSH_HOME` and folders such as `~/.dsh-work`                                 |
| Grok Build       | `~/.cursor/projects`, which includes sessions started in T3 Code but not in a terminal |

FleetFrog collects prompts, replies, tool calls and their results. It leaves out attachments and the agent's private reasoning. Grok Build mixes its reasoning with the text between steps, so FleetFrog keeps only its final answers.

Before anything leaves the computer, the FleetFrog agent removes passwords, tokens and keys that it recognises. It can miss some, so treat your sessions as private.

## Choose what to collect

Admins can turn each tool on or off for each machine in **Settings › Sessions**. To stop collecting from a machine altogether, turn off [**Agent sessions**](fleet.md#choose-what-each-machine-is-used-for) in its settings. Either way, sessions already collected stay.

### Keep sessions on a machine

To have a computer refuse to send any sessions, whatever the hub asks for, run this on it:

```sh
fleetfrog deny sessions
```

To do that before you add the computer, install the agent first:

```sh
curl -fsSL https://github.com/jameswyse/fleetfrog/releases/latest/download/install.sh | sh
~/.local/bin/fleetfrog deny sessions
```
