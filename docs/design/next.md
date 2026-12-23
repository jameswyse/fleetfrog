# What to build next

Written 22/12/2026, after Fleet, Projects, Sessions and Usage reached `v1`. It turns the [product vision](vision.md) and three architecture reviews into an ordered list. Each numbered item is one pull request, with its own tests and review.

The vision sets the test: replace your coding tool tomorrow, open another computer, and still have the decisions, files, usage history and instructions that matter. FleetFrog now has the history and the usage. A project doesn't bring them together yet, and an agent can't find its way to one without knowing a folder on a particular machine.

## 1. Protect what is saved

Done.

1. **Project edits and usage counting** ([#123](https://github.com/jameswyse/fleetfrog/pull/123)). A project edit could deadlock with the usage counter and report a failure for a change that was saved. Every write that moves sessions now takes the owner's history lock. Two indexes stop reads of a long session from going through all of it.
2. **Checks that didn't check** ([#125](https://github.com/jameswyse/fleetfrog/pull/125)). The project invariants job searched two commands deep, but breaking a rule takes three, so it passed on broken code. Session events had no shared examples between Rust and TypeScript, so a renamed field would have stopped collection without an error or a log line.

## 2. Picking up a project

1. **Projects from repositories.** Done in [#124](https://github.com/jameswyse/fleetfrog/pull/124). Most collected sessions belong to repositories that aren't in a project. Choose several and each becomes a project that its sessions join.
2. **An agent finds the session.** Done in [#126](https://github.com/jameswyse/fleetfrog/pull/126). The command line and MCP filter sessions by machine, tool, dates and text, and return when each was last active.
3. **An agent finds the project.** Done in [#127](https://github.com/jameswyse/fleetfrog/pull/127). `locate` needed a machine ID and an absolute path, and an agent doesn't know its machine ID. It now starts from a path, a repository's remote or a Jira key, and returns every match with what matched.
4. **A project opens on its work.** Done in [#128](https://github.com/jameswyse/fleetfrog/pull/128). The project page starts with its five latest sessions, each linked to the reader. A project without any says how sessions join it.
5. **A session without a project.** Done in [#132](https://github.com/jameswyse/fleetfrog/pull/132). When you move a session that has no project, you can link its repository to the project too, so its other sessions and later ones join.

Done when an agent in a fresh checkout on a second machine can name the project, find the last session about a topic and read it, using only FleetFrog's tools.

## 3. Repairs from the reviews

1. **Dashboard refreshes.** Done. A failed background refresh replaced the page you were reading with an error. The page now keeps the data and says it may be out of date.
2. **One way to do each thing in the hub.** Done in [#129](https://github.com/jameswyse/fleetfrog/pull/129). History requests are no longer tagged, untagged and tagged again, provider icons come through Effect's HTTP client, and unused code is gone.

## 4. Refinements

Small gaps in what already works, from the [backlog](../backlog.md) and from reviewing the architecture.

1. **Every match in a session.** Done. Searching inside a session stepped through the first 50 matching messages and tool events and stopped. It now steps through all of them and shows how many there are.
2. **Preferences that overwrite each other.** Preferences were saved as one record, so changing one on a second computer could undo a change made on the first. FleetFrog now sends only the preference that changed.
3. **Fleet updates.** Done. After any reading or scan, the hub read every working copy in the fleet again and sent the whole fleet to each open dashboard: 8 MB for 20 machines and 42 MB for 100. It now keeps what it has read until a machine reports a change, or for five minutes, and sends only what changed: about 1 KB for a reading.
4. **An agent checks a machine.** Done. `list` gave an agent only a machine's ID and name, so it couldn't tell which one to work on. `machines` adds the operating system, hardware, free disk space, memory use and whether the machine is online.
5. **Idle agents stay idle.** Done. Each time a dashboard connected, every agent checked all of its sessions and plan limits again. A tab left open through a hub update reconnected every few seconds, which kept two agents and the hub busy. Agents now check again only when what they collect changes, and an outdated tab waits to be reloaded.
6. **A demo of the whole product.** Done. `pnpm demo` ran with sign-in off, so Projects, Sessions and Usage were missing, and an account you created found them empty. It now signs you in as an invented person and shows projects, conversations, spending and plan limits.
7. **Session lists you can read.** Done. Titles and replies were cut off mid-word, replies showed Markdown symbols, and titles shared the width with columns that didn't need it. Shortened text now ends after a whole word, new replies read as plain text, and titles use the space the other columns leave.
8. **Dashboard on a phone.** Done. Wide tables, toolbars and dialogs overflowed a phone's screen or hid their controls. Each page now fits at 320 pixels wide.
9. **The sessions behind your usage.** Done. A spike in Usage led to a project, a model or a machine, but not to the work. The page now lists the ten sessions that cost the most or used the most tokens, with their subagents included, and each one opens.
10. **What a session cost.** Done. A session's header shows its estimated cost beside its tokens, with its subagents included.
11. **Large histories.** Done. Backing up a 6.4 GB database, which every upgrade does while the hub is offline, took 224 seconds and now takes 39. Counting imported usage on a new hub is about ten times faster.
12. **Slow connections.** Done. The first visit downloaded 2.1 MB. The hub now compresses pages, conversations and live updates, which leaves about 0.6 MB.
13. **One state for each form.** Done for the repository layout and the scanning intervals. Each kept its unsaved changes in several variables that every step had to keep in agreement.
14. **Which report you're reading.** Done. After you chose another period or filter on Usage, the old figures stayed on screen as if they were the answer. They now dim until the new report arrives.
15. **What was collected, and when.** Done. Settings counted the sessions collected from each machine and agent. It now shows the dates they cover too.
16. **Machine charts for everyone.** Done in [#159](https://github.com/jameswyse/fleetfrog/pull/159). Only admins could load the readings behind a machine's chart. Everyone who can open the page can now.
17. **Restored branches.** Done in [#154](https://github.com/jameswyse/fleetfrog/pull/154). A branch brought back after a cleanup lost its upstream and settings. It now gets both back.
18. **Repos by activity and usage.** Done in [#161](https://github.com/jameswyse/fleetfrog/pull/161). A switch on the Repos page showed each cell's Git state, latest session or cost. [#184](https://github.com/jameswyse/fleetfrog/pull/184) removed it, because the page is easier to read when it's only about Git.
19. **Missing Claude usage.** Done in [#160](https://github.com/jameswyse/fleetfrog/pull/160). Claude Code deletes sessions after 30 days, so totals that reach back before FleetFrog first collected are too low. Usage now says so.
20. **One unreadable session.** Done in [#162](https://github.com/jameswyse/fleetfrog/pull/162). One session the hub couldn't read stopped usage counting for everyone. The hub now skips it, and Usage says how many sessions its totals may be missing.
21. **Long conversations for agents.** Done in [#163](https://github.com/jameswyse/fleetfrog/pull/163). Every page of a conversation repeated the token totals and counted them again. Only the first page carries them now.
22. **Plan limits for agents.** Done in [#166](https://github.com/jameswyse/fleetfrog/pull/166). An agent whose client can read every project's sessions can see how much of each Claude and Codex plan is used, and choose a tool.

## 5. Sessions, agents and the Library

Decided on 23/12/2026.

1. **Decisions and results.** Done in [#167](https://github.com/jameswyse/fleetfrog/pull/167). Agents record a project's decisions and results as they work, and you confirm the results. The project opens on the ones still in force. See [how it works](outcomes.md).
2. **Two more agents.** Done in [#171](https://github.com/jameswyse/fleetfrog/pull/171) and [#178](https://github.com/jameswyse/fleetfrog/pull/178). FleetFrog collects sessions and usage from the DeepSeek harness and from Grok Build, which replaced Cursor. Both write conversations, models and token counts to files, as Codex and Claude Code do.
3. **Titles and nesting for sessions.** Done in [#172](https://github.com/jameswyse/fleetfrog/pull/172). Many sessions were started by another agent or app, so their titles were the first line of a machine-written prompt. Each session now has a title that describes its work, with the sessions it started beneath it. It works from the text FleetFrog already holds, without asking any other app.
4. **Asking FleetFrog from any agent.** Done in [#170](https://github.com/jameswyse/fleetfrog/pull/170) and [#179](https://github.com/jameswyse/fleetfrog/pull/179). The hub has its own MCP address, so Executor or a cloud agent connects once by signing in, with no install on each machine. An agent looking for earlier work gets a short answer that names the session and links to the right message.
5. **Timeline of a session.** Done in [#173](https://github.com/jameswyse/fleetfrog/pull/173) and [#187](https://github.com/jameswyse/fleetfrog/pull/187). Beside the conversation, each prompt is a tree of model replies, tool calls and subagents, with a bar for when each ran, how long it took and what it cost. A second view shows the sessions that a session started. The files don't record when a reply starts, so its bar runs from the step before it, and a tool's time includes any wait for approval. It uses only what FleetFrog already collects.
6. **Library.** Done in [#174](https://github.com/jameswyse/fleetfrog/pull/174), [#175](https://github.com/jameswyse/fleetfrog/pull/175), [#180](https://github.com/jameswyse/fleetfrog/pull/180), [#182](https://github.com/jameswyse/fleetfrog/pull/182), [#185](https://github.com/jameswyse/fleetfrog/pull/185) and [#186](https://github.com/jameswyse/fleetfrog/pull/186). Agents and people save documents, images, video and 3D models, and browse them in FleetFrog or from an agent. The files go in a folder the owner chooses. See [how it works](library.md), including the steps that remain.
7. **A shorter menu.** Done in [#181](https://github.com/jameswyse/fleetfrog/pull/181) and [#189](https://github.com/jameswyse/fleetfrog/pull/189). The menu is Fleet, Projects, Library, Usage, Sessions, Repos, Activity and Settings. Activity has since moved into Settings with the audit log.
8. **One Trash.** Done in [#189](https://github.com/jameswyse/fleetfrog/pull/189). It opens from the account menu and holds the repositories that admins moved to the trash and the Library items you deleted. Archive is a link from Repos.
9. **Audit log.** Done in [#195](https://github.com/jameswyse/fleetfrog/pull/195) and [#196](https://github.com/jameswyse/fleetfrog/pull/196). Activity became a page in Settings that also records changes to projects, Library items, clients, accounts, sign-in and collection, and keeps them for a year. Admins see that someone changed a project or a Library item, but not its name. The header still shows actions that are running.
10. **Plan limits.** Done in [#192](https://github.com/jameswyse/fleetfrog/pull/192), [#202](https://github.com/jameswyse/fleetfrog/pull/202), [#214](https://github.com/jameswyse/fleetfrog/pull/214) and [#219](https://github.com/jameswyse/fleetfrog/pull/219). Usage shows each plan's name, credits left, limit resets with their expiry dates, and whether the limit will last at the current pace. It includes Grok Build, and you can refresh it.
11. **An easier Usage page.** Done in [#193](https://github.com/jameswyse/fleetfrog/pull/193) and [#212](https://github.com/jameswyse/fleetfrog/pull/212). Costs line up when some prices are missing, the filters run from provider to day, and project and machine pages use the same chart.
12. **Library items in a chat.** Done in [#201](https://github.com/jameswyse/fleetfrog/pull/201), [#210](https://github.com/jameswyse/fleetfrog/pull/210), [#216](https://github.com/jameswyse/fleetfrog/pull/216) and [#221](https://github.com/jameswyse/fleetfrog/pull/221). A client that supports MCP Apps shows a saved item inside the chat. See [showing an item in a chat](library.md#showing-an-item-in-a-chat).
13. **Better answers for agents.** Done in [#194](https://github.com/jameswyse/fleetfrog/pull/194), [#198](https://github.com/jameswyse/fleetfrog/pull/198) and [#203](https://github.com/jameswyse/fleetfrog/pull/203). An agent can read the one message a search found, find the exact version of a Library item you confirmed, and see which prompts made a session slow or costly.
14. **Problems agents hit.** Done in [#207](https://github.com/jameswyse/fleetfrog/pull/207) and [#208](https://github.com/jameswyse/fleetfrog/pull/208). A third kind of [record](outcomes.md) holds what went wrong, what it cost and the workaround. Agents starting work read the open ones. An agent can mark one fixed, and only the owner can decide not to fix it.
15. **Teaching agents to use FleetFrog.** Done in [#211](https://github.com/jameswyse/fleetfrog/pull/211). FleetFrog has a guide that agents read once, and a few lines for your own global instructions. Neither goes in a project's repository, because other people working on it may not have FleetFrog.
16. **Records in the dashboard.** Done in [#217](https://github.com/jameswyse/fleetfrog/pull/217). You can add, change and delete a project's records without an agent.
17. **Transcripts you can read.** Done in [#220](https://github.com/jameswyse/fleetfrog/pull/220). Pasted code, logs and tagged blocks in a session have their own style, and session titles use the person's own words.

## 6. Before 1.0

Agreed on 23/12/2026.

1. **A project page with tabs.** Done in [#230](https://github.com/jameswyse/fleetfrog/pull/230) and [#240](https://github.com/jameswyse/fleetfrog/pull/240). The page had become a long stack of sections. Each now has its own tab, and the first is an overview: its services, records, problems, repositories by machine and latest sessions. The Repos tab does what Repos does for the project's own repositories, and opens each copy inside the project.
2. **Copies of one conversation.** Done in [#222](https://github.com/jameswyse/fleetfrog/pull/222). T3 Code continues a long Claude conversation in a new session and keeps the old one. The session list shows them as one row.
3. **A simpler installation.** Done in [#223](https://github.com/jameswyse/fleetfrog/pull/223), [#229](https://github.com/jameswyse/fleetfrog/pull/229) and [#235](https://github.com/jameswyse/fleetfrog/pull/235). v1 needed a machine with its own Docker Swarm. It now runs from one Compose file as two containers, the hub and PostgreSQL, and the first account needs a one-time code from the hub's log.
4. **Short, safe upgrades.** Done in [#226](https://github.com/jameswyse/fleetfrog/pull/226), [#228](https://github.com/jameswyse/fleetfrog/pull/228), [#233](https://github.com/jameswyse/fleetfrog/pull/233), [#234](https://github.com/jameswyse/fleetfrog/pull/234), [#237](https://github.com/jameswyse/fleetfrog/pull/237), [#251](https://github.com/jameswyse/fleetfrog/pull/251) and [#254](https://github.com/jameswyse/fleetfrog/pull/254). The hub is away for less time, saves a copy of its data before changing it, and refuses a database that skipped a migration. One command makes a backup and another restores it, on the same host or a new one. A machine can pair again without losing its history, and every pull request is tested as an upgrade. New installations use PostgreSQL 18, which builds the search index faster.
5. **Speed and resource use.** Done in [#227](https://github.com/jameswyse/fleetfrog/pull/227), [#232](https://github.com/jameswyse/fleetfrog/pull/232) and [#263](https://github.com/jameswyse/fleetfrog/pull/263). The agent uses about half the processor time when idle and reads almost nothing from disk. Searches for common words and long sessions open faster. Finding copies of a long conversation takes seconds instead of minutes. See [how to measure it](../performance.md).
6. **Phones and Safari.** Done in [#243](https://github.com/jameswyse/fleetfrog/pull/243), [#244](https://github.com/jameswyse/fleetfrog/pull/244) and [#245](https://github.com/jameswyse/fleetfrog/pull/245). Every page was checked at phone size and in WebKit.
7. **A review of the whole codebase.** Done in [#231](https://github.com/jameswyse/fleetfrog/pull/231), [#236](https://github.com/jameswyse/fleetfrog/pull/236), [#239](https://github.com/jameswyse/fleetfrog/pull/239), [#242](https://github.com/jameswyse/fleetfrog/pull/242), [#247](https://github.com/jameswyse/fleetfrog/pull/247), [#248](https://github.com/jameswyse/fleetfrog/pull/248), [#249](https://github.com/jameswyse/fleetfrog/pull/249), [#250](https://github.com/jameswyse/fleetfrog/pull/250), [#252](https://github.com/jameswyse/fleetfrog/pull/252), [#253](https://github.com/jameswyse/fleetfrog/pull/253), [#255](https://github.com/jameswyse/fleetfrog/pull/255), [#256](https://github.com/jameswyse/fleetfrog/pull/256), [#257](https://github.com/jameswyse/fleetfrog/pull/257), [#258](https://github.com/jameswyse/fleetfrog/pull/258) and [#259](https://github.com/jameswyse/fleetfrog/pull/259). It covered architecture, Effect, tests and the Rust agent. The main fixes: the agent removes only the credential from a session instead of the text around it, more than six dashboard tabs work over plain HTTP, and a test keeps the hub reading what every agent since 1.0 sends.
8. **An installation by a stranger.** Done in [#260](https://github.com/jameswyse/fleetfrog/pull/260) and [#261](https://github.com/jameswyse/fleetfrog/pull/261). An agent with only the guide installed the hub on a clean machine, paired a machine and fixed what got in its way. Adding a machine now takes one command.
9. **1.0.0.** Released on 24/12/2026. The published image and downloads were checked on Linux, on x86-64 and ARM64, and on macOS, and a real installation moved to them with its data.

## Decisions to make first

Most of these change what FleetFrog is, or are hard to take back, so they need a decision and usually a concept before any code.

- **Whether Repos stays.** The project page's Repos tab takes over what Repos does for one project. Repositories without a project, and work across every repository at once, would still need a place. Until that's decided, Repos shows only Git state.
- **Skills.** Comparing skills across machines needs the agent to read skill folders, which widens what it collects. Start with names and content hashes.
- **Coding agents on each machine.** Show which coding agents a machine has, their versions and whether someone is signed in, and later install or update them. Until then, each feature that runs one checks for itself.
- **Work running now.** Collection reports finished lines, so it can say when a session was last active, but not that it's waiting for you.
- **Export.** A project's links, references, sessions and usage, written by the command line. A documented format is a promise to the people who build on it, so agree on its shape first.
- **Shared toolbar controls and saved views.** Sessions, Usage, Projects and Fleet each define their own toolbar controls, date ranges and saved views. Sharing them changes how the pages look.

## Left out

- An inbox of suggested projects. The vision says nothing needs sorting before you can start.
- Parent projects, until someone needs one.
