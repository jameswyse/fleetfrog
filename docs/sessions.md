# Sessions

Sessions are your past conversations with coding agents, collected from all your computers. You can search them, read them and see what they cost.

Your sessions are private. Other people on the same hub can't read them, and neither can an agent unless you [allow it](mcp.md#choose-what-a-client-can-do).

A computer's sessions belong to the person who added it to Fleet, so only add computers whose sessions should be yours.

## Find a session

Search finds words in titles, messages and tool calls. It looks for the exact phrase first, ignoring case. If nothing matches, it looks for all your words in any order in a single title, message or tool call. Try up to eight words, including one of at least three letters or digits. You can also filter by group, project, machine, provider and date.

To find a command that worked, search a project's sessions for a phrase from the prompt. Open **Last successful command** to see the command and its output in the timeline. FleetFrog skips background commands and calls with no recorded outcome.

**Filters › Edited file** finds the sessions that edited a file, and each one opens at its last edit. Enter the file's name or the end of its path. A full path finds only that file, including in the repository's other clones and worktrees. Newly collected edits can include both names of a file renamed by Codex and notebooks named in Claude edit results. Agents don't record every edit, especially those made by shell commands, so a session can be missing.

The list starts with the sessions that were active most recently. New sessions appear automatically. The list keeps its order while you scroll down, select text, drag or use a menu. At the top, it waits five seconds after you stop moving the pointer over a row or using the keyboard on it. In **View options**, you can change the sort order, choose columns and drag them into place. Nested sessions use the same columns. **Duration** is how long the session lasted, and **Working time** is how long the agent worked.

On a phone, turn on **View options › More details** to see prompt counts and timings or change the row height and columns. Your browser remembers this choice for Sessions.

If you change the row height in one tab and turn off nesting in another, FleetFrog keeps both changes. If you change the same setting in both tabs, the last save wins.

Right-click a session to see the files it edited, move it to another project or delete it. On a touchscreen, hold it instead.

## Read a session

On a phone, open **Details** for the full title, timing, prompt count, sessions started, tokens and cost. You can also go to the previous or next session there. Tap the magnifying glass or press `/` to search from anywhere in the conversation.

- **Conversation** shows each prompt and reply, with the tool calls between them. Replies can show [maths](library.md) in Markdown. Searching shows the source so you can find the original notation. Open an edit to see the lines it changed. It marks calls that failed and the points where the agent compacted the conversation.
- **Timeline** shows how long each prompt took and what it cost. When the session started others, such as subagents, **Whole session** shows when each of them was working, and the sessions they started open in place.
- **Saved** links to each Library item or problem and the step that saved it. If the session saved several versions, it links to the last one it saved. It appears once the session has saved something.

Each group on the timeline has its own scale. Breaks in a line mark long waits. Tool times include waits for approval.

The prompt timeline shows CPU, memory and GPU use across the machine that recorded the session, including other programs. The hub keeps readings for a week. A short prompt can fall between readings. For long prompts, the chart averages readings in up to 60 intervals. The peak comes from the individual readings.

The list of prompts groups a long session by day and folds messages that other agents sent. Sessions that a prompt started appear under it, and each of them links back to that prompt.

When the tool records a failed or interrupted reply, you can still read any text it produced. A fork links to its original session if you have access and the tool recorded the link. Older forks may have no link until the agent sends the session again. DeepSeek Harness records the source of a side conversation. Its current format omits the source of an ordinary fork. Grok records the outcome of a run without identifying the prompt it answered.

A full copy of a Codex conversation can share one row with its original. Once the messages differ, the sessions appear separately.

A session takes the title its tool saved for it, including one you gave it there. Without one, its title is the start of your first message.

When FleetFrog can identify the session that sent a [T3 Code](https://t3.codes) request, it lists the new session beneath it, even across machines.

Sessions from a T3 Code thread take the thread's title, and **Open in T3 Code** opens the thread in its desktop app, mobile app or website. When a thread moves to another provider, it stays one row in the list, with its earlier sessions beneath the latest one. Titles and links can take a while to appear as FleetFrog reads older sessions.

From the menu on a session, you can see the files it edited, find other sessions in its folder, move it to another project or delete it. A deleted session isn't collected again.

When an agent starts a session in a Claude scratchpad, FleetFrog can use the scratchpad's folder to identify the session that started it. If the new session has no linked folder or repository, it takes the starter's project.

A folder search includes subfolders and skips linked worktrees. When FleetFrog knows the repository, it filters by that too, so you can tell apart repositories that used the same folder. Remove the repository filter to see them all. In MCP, pass `machine`, `folder` and `repository` to `sessions-list` to find a single checkout.

## What's collected

If you continue a session on another machine, FleetFrog still collects it from the first machine while it's paired. The hub log shows which machine tried to sync the same sessions.

| Tool             | Where FleetFrog looks                                                                  |
| ---------------- | -------------------------------------------------------------------------------------- |
| Codex            | `~/.codex`, `CODEX_HOME` and folders such as `~/.codex-work`                           |
| Claude           | `~/.claude`, `CLAUDE_CONFIG_DIR` and folders such as `~/.claude-work`                  |
| DeepSeek Harness | `~/.dsh`, `DSH_HOME` and folders such as `~/.dsh-work`                                 |
| Grok             | `~/.cursor/projects`, which includes sessions started in T3 Code but not in a terminal |
| Pi               | `~/.pi/agent`, `PI_CODING_AGENT_DIR` and `PI_CODING_AGENT_SESSION_DIR`                 |
| OpenCode         | `~/.local/share/opencode`, `XDG_DATA_HOME` and `OPENCODE_DB`                           |
| Kimi Code        | `~/.kimi-code` and `KIMI_CODE_HOME`                                                    |
| Antigravity      | `~/.gemini` and the folders T3 Code gives Antigravity                                  |
| ZCode            | `~/.zcode/cli/db/db.sqlite`, `ZCODE_SESSION_DB_PATH` and `ZCODE_SESSION_DB`            |

**Incomplete** on a session means the rest is still arriving. **Ended short** means its log was deleted from the computer before FleetFrog had all of it, so the session keeps what was collected.

FleetFrog collects prompts, replies, tool calls and their results. It also collects how the agent worked, such as which calls failed, how long they took, which files changed and the settings in use. It leaves out attachments and the agent's private reasoning. For Grok, it keeps only the final answers. For Antigravity, background command output appears once the task log has gone ten minutes without a change.

Before anything leaves the computer, the FleetFrog agent removes passwords, tokens and keys that it recognises. It can miss some, so treat your sessions as private.

## Choose what to collect

In **Settings › Sessions**, admins can search by machine name or hostname and expand a machine to choose individual tools. **All on** turns on collection for the tools the connected machine supports and allows. **All off** also works while the machine is offline. Turning off collection keeps existing sessions.

### Keep sessions on a machine

To stop a computer from sending any sessions, run this on it:

```sh
fleetfrog agent deny sessions
```

To do that before you add the computer, install the agent first:

```sh
sh -c 'installer=$(curl -fsSL https://github.com/jameswyse/fleetfrog/releases/latest/download/install.sh) && sh -c "$installer" && ~/.local/bin/fleetfrog agent deny sessions'
```

### Keep a folder's sessions on a machine

To leave out the sessions from one folder, such as a client's, run this on the computer:

```sh
fleetfrog agent deny sessions ~/clients/acme
```

Run `fleetfrog agent allow sessions ~/clients/acme` to collect them again, and `fleetfrog status` to see the folders you've chosen. If you [allow dashboard management](fleet.md#choose-what-the-hub-can-do), a signed-in admin can see and change the list under **Settings › Agents**. The dashboard and connected clients can only exclude folders the agent can find. For a disconnected drive, run `fleetfrog agent deny sessions <folder>` on the machine.

Removing an exclusion can send past and future sessions to the hub. Turn off management on the machine if you want to keep that choice local.

FleetFrog leaves out a session that ever worked in the folder, in a link to it or in one of its Git worktrees, along with the session's subagents and forks. That includes a session that started somewhere else and ran a command in the folder. Once you've chosen a folder, it also leaves out any session when it can't tell where the session ran.

- Sessions already collected stay on the hub until you delete them. So does anything a session sent before it moved into the folder. To find them, search Sessions for the folder's path. Not every session mentions it, so check that computer's other sessions from around those dates too.
- A session that works somewhere else but reads the folder's files is still collected.
- FleetFrog goes by the folder the coding agent records, not by the text of a command. A session that only runs commands such as `cd ~/clients/acme && ls` is usually still collected.
- Another clone of the same repo is a separate folder, so choose that too.
- FleetFrog can't recognise a worktree you deleted before you chose the folder, so choose the worktree's old path too.
- The folder's repos still appear in Fleet.
