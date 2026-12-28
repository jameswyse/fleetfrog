# @fleetfrog/agent

## 1.4.0

### Minor Changes

- Clone a GitHub repo onto selected machines from Repos, the CLI or MCP, even when no machine has a copy yet. ([#651](https://github.com/jameswyse/fleetfrog/pull/651))
- In Repos → Clean up, measure repo folders on selected machines, choose worktrees and main copies, then review what to remove. You can also clear build files and keep the code. ([#675](https://github.com/jameswyse/fleetfrog/pull/675))
- Keep partial Library uploads of 8 MiB or more so a retry can send just the remaining bytes. ([#672](https://github.com/jameswyse/fleetfrog/pull/672))
- See how busy the machine was during a prompt in the session timeline and with `sessions-timeline`. ([#669](https://github.com/jameswyse/fleetfrog/pull/669))
- Disk measurements now identify the checkout so the agent can detect a replacement folder and check for local work before a Clean up removal. ([#654](https://github.com/jameswyse/fleetfrog/pull/654))

### Patch Changes

- Fast-forward parked branches from Repos, the CLI, or MCP. ([#627](https://github.com/jameswyse/fleetfrog/pull/627))
- Tell agents whether scripts are on and what works in a saved web page. ([#673](https://github.com/jameswyse/fleetfrog/pull/673))
- Clean up can remove worktrees and move main copies to Trash when they contain ignored files such as `.DS_Store` or `tsconfig.tsbuildinfo`. It also recognises `.pnpm` folders as rebuildable. ([#676](https://github.com/jameswyse/fleetfrog/pull/676))
- Remember a saved web page's ticks and other localStorage values across versions and devices. ([#674](https://github.com/jameswyse/fleetfrog/pull/674))

## 1.3.0

### Minor Changes

- Read your Antigravity command-line sessions and see their token counts and costs in Usage. ([#443](https://github.com/jameswyse/fleetfrog/pull/443))
- Searching the Library now puts the best matches first and shows the line that matched, for people and agents. Your words can be anywhere in an item, and the code inside a web page no longer counts as a match. ([#412](https://github.com/jameswyse/fleetfrog/pull/412))
- Usage shows what each branch cost, with a link to its pull request. `usage-show` groups by branch too. ([#470](https://github.com/jameswyse/fleetfrog/pull/470))
- A hub or agent built from source shows the commit it was built from beside its version, such as `1.2.0 (62ffe9baa)`. The `machines-list` tool and `fleetfrog machines` give the commit too. A released version looks the same as before. ([#501](https://github.com/jameswyse/fleetfrog/pull/501))
- Exclude a folder from session collection with `fleetfrog agent deny sessions <folder>`. ([#495](https://github.com/jameswyse/fleetfrog/pull/495))
- Let individual MCP clients and CLI tokens change settings such as model and GitHub Actions runner prices, scanning intervals and machine groups when you allow it. ([#557](https://github.com/jameswyse/fleetfrog/pull/557))
- Usage shows what each repository cost, including work outside a project. Choose **Repository** above the chart, or pick one in the **Filter** menu. Agents can ask for the same with `usage-show`. ([#389](https://github.com/jameswyse/fleetfrog/pull/389))
- Say when a repository with an `origin` remote is damaged, instead of leaving it out or showing it as empty. ([#492](https://github.com/jameswyse/fleetfrog/pull/492))
- Follow examples from `insights-show` to the relevant step in a session. The time windows in `limits-show` match the labels on the Limits page. ([#453](https://github.com/jameswyse/fleetfrog/pull/453))
- Agents give a link that always opens the newest version of a Library item, unless they were asked about an exact version. ([#435](https://github.com/jameswyse/fleetfrog/pull/435))
- Find the sessions that edited a file, from the Sessions filter, a session's list of edited files or `sessions-list`. A session also links to the others in its folder. ([#451](https://github.com/jameswyse/fleetfrog/pull/451))
- Edits in a session show line numbers where they are known: for edits by Claude Code to one place in a file, and for the new files in a patch. Each agent reads its session logs again after it updates, to find the lines of earlier edits. ([#506](https://github.com/jameswyse/fleetfrog/pull/506))
- Library items can go in folders inside their project, and the ones you open most can be pinned to the top. Agents see a project's folders and pins, and can move, rename and pin items with `library-edit`. ([#441](https://github.com/jameswyse/fleetfrog/pull/441))
- An admin's agent can ask to delete a copy for good, delete items in the Trash, or remove a worktree that holds changes, ignored files or a lock. You review and approve each request on a page that names what you'd lose. ([#584](https://github.com/jameswyse/fleetfrog/pull/584))
- An admin's agent can ask to start emptying the Trash automatically, to empty it sooner, or to remove a machine from FleetFrog. You approve each request on a page that lists the copies that would go first, or what FleetFrog would forget. ([#585](https://github.com/jameswyse/fleetfrog/pull/585))
- `insights-failures` counts why tool calls failed, such as a missing command, a refused permission or a failed test, with an example of each. `insights-show` can group by `reason`. ([#418](https://github.com/jameswyse/fleetfrog/pull/418))
- `fleetfrog` prints a readable, coloured answer for each command in a terminal, with tables that fit its width. Pipes and scripts still get JSON. A name after a group opens it, as in `fleetfrog projects Orchard`, and `fleetfrog actions run pull --target all` pulls every copy that's ready. ([#582](https://github.com/jameswyse/fleetfrog/pull/582))
- Measure Claude Code skill loads and added copies in Insights, including earlier sessions whose logs are still available. ([#551](https://github.com/jameswyse/fleetfrog/pull/551))
- Let an admin's MCP clients and CLI archive and unarchive copies, move an inspected copy to the Trash, restore from it and forget unavailable copies. This needs **Allow repo and machine actions**. ([#581](https://github.com/jameswyse/fleetfrog/pull/581))
- Let an admin's MCP clients and CLI move branches and stashes to the Trash, and remove an inspected worktree with no uncommitted changes or ignored files other than caches. This needs **Allow repo and machine actions**. ([#583](https://github.com/jameswyse/fleetfrog/pull/583))
- See Antigravity plan limits on **Limits** and with `limits-show`. Update FleetFrog on machines that have both T3 Code and `agy`. ([#512](https://github.com/jameswyse/fleetfrog/pull/512))
- Let an admin's MCP clients and CLI inspect a repo before a cleanup, measure disk use, update agents and change the folders FleetFrog looks in for repos. This needs **Allow repo and machine actions**. ([#580](https://github.com/jameswyse/fleetfrog/pull/580))
- A machine's new Disk tab shows what fills its disk, from working copies and their build output to agent sessions, containers and package caches. It also lists the largest working copies and those unchanged for a month. ([#410](https://github.com/jameswyse/fleetfrog/pull/410))
- Let authorised clients pull and clone repos, switch branches without discarding changes and stash changes. Recheck the checkout on the machine before changing working files. ([#571](https://github.com/jameswyse/fleetfrog/pull/571))
- Ask an agent whether a plan is likely to run out before it resets.
- Ask an agent connected to FleetFrog, or `fleetfrog machines show <id>`, which coding agents a computer has installed and their versions. Update the hub first, then the FleetFrog agent on that computer. ([#521](https://github.com/jameswyse/fleetfrog/pull/521))
- Connect your Tailscale network in **Settings › Tailscale**, and FleetFrog warns admins 14 days before a machine's key expires and it drops off the network. A machine's page shows its Tailscale address, name and version, and whether an update is available. The settings page also lists the Linux and macOS devices that aren't in FleetFrog, to add or ignore. FleetFrog only reads the network, and finds a machine once its agent is updated. ([#394](https://github.com/jameswyse/fleetfrog/pull/394))
- Find and read your Kimi Code sessions, and count them in Usage, as with your other agents. ([#403](https://github.com/jameswyse/fleetfrog/pull/403))
- Rename a Library folder without breaking links or pins from the dashboard, CLI or MCP. You need edit access to every item. Only the owner can rename a folder that includes items in the trash. ([#636](https://github.com/jameswyse/fleetfrog/pull/636))
- A decision recorded about a Library item now shows on that item, and agents read it with the item. ([#370](https://github.com/jameswyse/fleetfrog/pull/370))
- Archive a Library item that's been replaced or turned out to be wrong, so people and agents stop finding it. Say what replaces it, and the old item links to the new one. To see archived items, choose **Archived** in the **Filter** menu. Agents can archive and restore items too. ([#370](https://github.com/jameswyse/fleetfrog/pull/370))
- Use `fleetfrog` for the command line and the machine agent. Sign in with `fleetfrog login`, then try `fleetfrog projects`, `fleetfrog repos local` or `fleetfrog library search`. Scripts can set `FLEETFROG_HUB_URL` and `FLEETFROG_TOKEN`. Move machine commands under `fleetfrog agent` and local MCP clients to `fleetfrog mcp`. Run `fleetfrog agent install` after updating an existing service. ([#573](https://github.com/jameswyse/fleetfrog/pull/573))
- An agent can ask you to delete a project, record, session or one version of a Library item for good. Review what you'd lose and approve or decline the request in the dashboard. ([#588](https://github.com/jameswyse/fleetfrog/pull/588))
- `fleetfrog problems` and `problems-list` show the open problems in every project from any folder, and `fleetfrog projects` and `projects-list` list just your projects. ([#582](https://github.com/jameswyse/fleetfrog/pull/582))
- Find open pull requests, direct review requests and local branches in Repos or with `repos-list`. In the grid, choose **View** then **Sessions** to compare the latest session on each machine. ([#559](https://github.com/jameswyse/fleetfrog/pull/559))
- Agents can find which Library item and version a file is. `library-search` takes the file's SHA-256 checksum, and `fleetfrog library search` takes its path with `--file`. ([#476](https://github.com/jameswyse/fleetfrog/pull/476))
- `sessions-timeline` takes `prompt` to show one prompt's steps, and how long the model, tools, subagents and waiting for you each took. `usage-show` shows how much of a session's cost was its subagents. ([#432](https://github.com/jameswyse/fleetfrog/pull/432))
- Sessions from T3 Code take their thread's title and have an **Open in T3 Code** button. A machine's page shows its T3 Code version. ([#371](https://github.com/jameswyse/fleetfrog/pull/371))
- An agent that saves a new Library item is told about items with a similar title in the same project, so it can archive one its work replaces. ([#370](https://github.com/jameswyse/fleetfrog/pull/370))
- Group Usage by token type or speed to see what makes up the estimated cost and how much extra fast responses cost. ([#616](https://github.com/jameswyse/fleetfrog/pull/616))
- Sessions show the title that Codex, Claude Code, DeepSeek Harness or Pi gave them, or that you gave them there, instead of the opening request. Codex sessions you already have get their titles straight away. Others get theirs after you next use them. ([#511](https://github.com/jameswyse/fleetfrog/pull/511))
- Search and read your ZCode sessions and see their token use and estimated cost in Usage. ([#459](https://github.com/jameswyse/fleetfrog/pull/459))

### Patch Changes

- The CLI and MCP name unpushed branches and point you to the machine where FleetFrog last saw unfinished work. If two machines have the same name, use the ID in the hint. ([#616](https://github.com/jameswyse/fleetfrog/pull/616))
- Find open pull requests beyond GitHub's first page. If the hub isn't connected to GitHub, FleetFrog also shows pull requests the GitHub CLI found on your machines, even when there's no local branch. ([#620](https://github.com/jameswyse/fleetfrog/pull/620))
- When the agent stops a Git command that takes too long, it also stops the processes that command started. ([#434](https://github.com/jameswyse/fleetfrog/pull/434))
- See how long each Pi tool call took, even when several results arrived together. ([#616](https://github.com/jameswyse/fleetfrog/pull/616))
- Fleet shows attached writable Mac drives and Linux LVM thin pools the agent can read. It counts shared space once and warns if the filesystem containing your home folder is nearly full, even when the pool has space. ([#628](https://github.com/jameswyse/fleetfrog/pull/628))
- Discard only the changes you reviewed. If something changed since, the machine leaves it alone. ([#578](https://github.com/jameswyse/fleetfrog/pull/578))
- Scanning several worktrees of one repo together makes fewer requests to GitHub. ([#619](https://github.com/jameswyse/fleetfrog/pull/619))
- The agent uses about half as much processor time on an idle Mac, because it asks macOS for the disk's space directly instead of starting another program every minute. ([#424](https://github.com/jameswyse/fleetfrog/pull/424))
- See the computer model on more Linux PCs. ([#628](https://github.com/jameswyse/fleetfrog/pull/628))
- Use `--` before a name that looks like a command option. A command can finish even if another program stops reading its output. ([#575](https://github.com/jameswyse/fleetfrog/pull/575))
- Keep worktrees with a paused cherry-pick or revert. When removing a worktree, save commits held only by its private refs as branches you can restore from Trash. ([#591](https://github.com/jameswyse/fleetfrog/pull/591))
- The `usage-show` and `sessions-timeline` tools tell agents when a cost may include prices set by an admin. ([#430](https://github.com/jameswyse/fleetfrog/pull/430))
- Use much less memory in an agent built from source on Linux, on a machine with thousands of sessions. ([#490](https://github.com/jameswyse/fleetfrog/pull/490))
- See how much disk space belongs to a working copy alone, including its dependencies and build output. On a Mac, the estimate may take longer to appear after a write. ([#616](https://github.com/jameswyse/fleetfrog/pull/616))
- Read the output of Antigravity commands that ran in the background. ([#646](https://github.com/jameswyse/fleetfrog/pull/646))
- Stop before using the pairing code if the installer download fails or the Linux user has no systemd session. ([#396](https://github.com/jameswyse/fleetfrog/pull/396))
- In Local work, see recent edits and stashes first. Linked worktrees show the same stashes. Update the agent to get the new order. ([#658](https://github.com/jameswyse/fleetfrog/pull/658))
- Keep a worktree when a rebase, merge or other Git operation is in progress in it. Finish or abort the operation before you remove the worktree. ([#583](https://github.com/jameswyse/fleetfrog/pull/583))
- Treat `.ubq` folders as caches when inspecting a repo and measuring disk use. ([#583](https://github.com/jameswyse/fleetfrog/pull/583))
- Use `fleetfrog actions list inspection-files` to list changed and untracked files, stashes and unpushed tags from an inspection. ([#584](https://github.com/jameswyse/fleetfrog/pull/584))
- Put a stash back if another program saves it while FleetFrog is dropping an older one and Git drops the new one instead. ([#583](https://github.com/jameswyse/fleetfrog/pull/583))
- Give way to your desktop apps and other background services when a Linux machine with systemd 252 or later is busy. Run `fleetfrog agent install` again to apply this to an agent you've already installed. ([#491](https://github.com/jameswyse/fleetfrog/pull/491))
- Before discarding changes, FleetFrog rechecks the repo, branch, commit and, when available, the full list of changed files. When switching branches, preview files that would be replaced and see which changes Git kept. ([#616](https://github.com/jameswyse/fleetfrog/pull/616))
- Find sessions from one checkout by machine, folder and repo in the dashboard, CLI and MCP. ([#616](https://github.com/jameswyse/fleetfrog/pull/616))
- Find newly collected Codex file moves by either filename and Claude Code notebook edits by notebook name. ([#616](https://github.com/jameswyse/fleetfrog/pull/616))
- Keep checking active repositories at their own pace when Git takes longer to check quiet ones. ([#586](https://github.com/jameswyse/fleetfrog/pull/586))
- Run `fleetfrog ssh <machine>` to connect using your OpenSSH settings. FleetFrog uses the machine's configured SSH name or falls back to its hostname. See both with `fleetfrog machines show <name>`. ([#616](https://github.com/jameswyse/fleetfrog/pull/616))
- Update the CLI to 1.3.0 when you update the hub. In CLI 1.2, `fleetfrog-cli plan-limits` can fail when the hub reports Antigravity. The new CLI can read sessions, plan limits and Library items from newer hubs even when it doesn't recognise an agent or file type. ([#550](https://github.com/jameswyse/fleetfrog/pull/550))
- The CLI shows how much of each machine's disk and memory is in use as a percentage. When you search the Library by checksum, the suggested command opens the matching file at the version you found. ([#593](https://github.com/jameswyse/fleetfrog/pull/593))
- Review and pull all clean working trees of a repo on one machine. See which folders will be skipped and why. In a script, use `--revision` with `fleetfrog actions run pull` to pull only what you reviewed. ([#628](https://github.com/jameswyse/fleetfrog/pull/628))
- Compare Node.js, pnpm, Git and Docker versions across machines alongside coding agent versions. ([#646](https://github.com/jameswyse/fleetfrog/pull/646))
- The CLI names options it doesn't recognise and confirms a Library save with `SavedToLibrary`. ([#378](https://github.com/jameswyse/fleetfrog/pull/378))
- On a Mac, get instructions for allowing local network access when pairing or checking agent status. ([#628](https://github.com/jameswyse/fleetfrog/pull/628))
- Preview where a repo will move when its folder is a symbolic link. Git repair instructions include the worktree path when known. FleetFrog checks for commits and paused Git operations before removing a worktree. ([#616](https://github.com/jameswyse/fleetfrog/pull/616))
- See how many coding agent processes are running under the same user account as FleetFrog on each machine, including Grok Build on Linux. The count includes idle processes and doesn't trigger alerts. ([#636](https://github.com/jameswyse/fleetfrog/pull/636))
- A network drive that stops answering no longer freezes the agent. The machine stays connected and its other repositories keep updating, while those on the drive keep their last known state until it answers again. ([#431](https://github.com/jameswyse/fleetfrog/pull/431))
- Stop a stash, discard or branch switch from losing untracked files that sit where Git puts a tracked file back. ([#578](https://github.com/jameswyse/fleetfrog/pull/578))
- Run fewer Git commands for repositories with stashes or detached worktrees that haven't changed. ([#489](https://github.com/jameswyse/fleetfrog/pull/489))
- FleetFrog measures disk use daily when the machine is plugged in and idle. The dashboard tells you when the agent needs an update to measure disk use. ([#616](https://github.com/jameswyse/fleetfrog/pull/616))
- Show the Codex credit balance even when it is zero. ([#565](https://github.com/jameswyse/fleetfrog/pull/565))
- If a `before` filter is invalid, the error identifies the filter. ([#378](https://github.com/jameswyse/fleetfrog/pull/378))
- Searching sessions also finds a session by its title. ([#407](https://github.com/jameswyse/fleetfrog/pull/407))
- The agent uses less processor time while nobody has FleetFrog open. It looks for new session text every minute instead of every 15 seconds. ([#437](https://github.com/jameswyse/fleetfrog/pull/437))
- Refuse to remove a worktree when stashing its changes would overwrite a file, such as an ignored one inside a folder that replaced a tracked file. ([#584](https://github.com/jameswyse/fleetfrog/pull/584))
- Keep the current agent if the download cannot read the saved pairing or policy, or confirm its version with the hub. ([#461](https://github.com/jameswyse/fleetfrog/pull/461))
- When only one copy or item is ready, the CLI can select it for `archive`, `unarchive` or `restore`. ([#616](https://github.com/jameswyse/fleetfrog/pull/616))
- Choose Fahrenheit for machine temperatures and see GPU use on Macs and supported Linux machines. ([#646](https://github.com/jameswyse/fleetfrog/pull/646))
- See the tool refusal rate in Insights. For calls that timed out, Sessions and `fleetfrog insights failures` show how long the call ran when the log includes a duration. ([#628](https://github.com/jameswyse/fleetfrog/pull/628))
- Refuse Library files that belong in a `.git` folder. ([#416](https://github.com/jameswyse/fleetfrog/pull/416))
- See the first file a patch changes and how many others it affects in the session, Timeline and `insights-failures`. ([#487](https://github.com/jameswyse/fleetfrog/pull/487))
- Keep uncommitted and unpushed work visible with its last reading when a checkout becomes unavailable. Reconnect the drive or check the folder permissions to refresh it. You can also forget the checkout without touching its files. ([#560](https://github.com/jameswyse/fleetfrog/pull/560))
- Empty the trash again to finish deleting an item if the agent stopped after removing its files. ([#463](https://github.com/jameswyse/fleetfrog/pull/463))
- Give agents shorter answers. `projects-show` and `projects-find` leave out linked worktrees, `machines-list` compares the figures that matter, and `library-show` lists the first 20 files. Each can still return everything.
- New CLI sign-ins include the computer's hostname so you can tell them apart in **Settings › Clients**. ([#579](https://github.com/jameswyse/fleetfrog/pull/579))
- When you upgrade, update saved MCP calls to use `project` and `machine` in place of the top-level arguments `projectId` and `machineId`. ([#378](https://github.com/jameswyse/fleetfrog/pull/378))

## 1.2.0

### Minor Changes

- See new messages in a running session sooner. While the dashboard is on screen, machines that are up to date check for them after as little as 5 seconds instead of 15. Busy computers and slow connections wait longer. ([#360](https://github.com/jameswyse/fleetfrog/pull/360))
- See CPU, memory, network speed and temperature change every two seconds on Fleet and a machine's page. Figures that stop arriving are marked. Update each machine's agent to get live readings. ([#342](https://github.com/jameswyse/fleetfrog/pull/342))
- See a saved file, commit or new branch on the dashboard within about 10 seconds, and a new clone or worktree within about 30, while the dashboard is on screen. A machine with many repos checks the ones you've used in the last hour first. If the pace while the dashboard is on screen was still the old 30 seconds, it's now 10. Update each machine's agent to get the faster checks. ([#351](https://github.com/jameswyse/fleetfrog/pull/351))
- See new and merged pull requests sooner for repos you've used in the last hour, while the dashboard is on screen. This needs the GitHub CLI signed in on the machine. ([#359](https://github.com/jameswyse/fleetfrog/pull/359))
- See a machine's network speed and CPU temperature on its Overview, now and over the last hour, day or week. Coding agents get the latest figures too. Update each machine's agent to start collecting them. ([#332](https://github.com/jameswyse/fleetfrog/pull/332))

## 1.1.0

### Minor Changes

- Upload sessions over slow and unreliable connections. A new session arrives while older ones upload, an interrupted upload carries on where it stopped, and a very large message no longer stops the agent. ([#289](https://github.com/jameswyse/fleetfrog/pull/289))
- Collect sessions about three times faster over a slow connection. The agent now compresses what it sends, once the hub and the agent are both updated. ([#306](https://github.com/jameswyse/fleetfrog/pull/306))
- A machine's page lists every disk and ZFS pool it has, and a pool shows its usable space instead of one dataset. Fleet adds a machine's disks together. To show the fullest disk or a particular one, change **Disk use** in the machine's settings. A disk that is nearly full is named, even when the machine has plenty of space elsewhere. In the output of `machines`, `usage.disks` replaces `usage.disk`. ([#268](https://github.com/jameswyse/fleetfrog/pull/268))
- Find and read your OpenCode sessions, and count them in Usage, as with your other agents. ([#325](https://github.com/jameswyse/fleetfrog/pull/325))
- Find and read your Pi Coding Agent sessions, and count them in Usage, as with your other agents. ([#319](https://github.com/jameswyse/fleetfrog/pull/319))
- Conversation and Timeline show which tool calls failed, were denied, were cancelled or timed out, and where the agent compacted the conversation. A compaction's summary no longer counts as one of your prompts. Agents send this for existing sessions too, in the background after they update. ([#299](https://github.com/jameswyse/fleetfrog/pull/299))
- Sessions show more of what happened. Messages you send while Claude Code is working now appear, and so do the output of Grok Build's commands and its final answers. When the agent finds a private key, it removes the key and keeps the text around it. After the update, each machine sends the sessions this changes again, once. ([#316](https://github.com/jameswyse/fleetfrog/pull/316))

### Patch Changes

- FleetFrog checks more before it deletes work for good. A commit or tag counts as safe only if a remote has it now, not when the machine last heard about it. Permanent deletion stops when a file outside a cache was saved after you reviewed the copy, and so does removing a worktree when an ignored file was. Stashing refuses, instead of losing the edit, when Git hides a change in a file with an unusual name. ([#303](https://github.com/jameswyse/fleetfrog/pull/303))
- Repos and the `repos` tool no longer call a copy clean when a detached HEAD holds commits that no branch, tag or remote has. They count as commits to push. Machines report them once their agent updates. ([#291](https://github.com/jameswyse/fleetfrog/pull/291))
- The agent checks repositories with fewer Git commands. On a Mac that uses Apple's Git, a check took less than half the processor time in our tests. ([#297](https://github.com/jameswyse/fleetfrog/pull/297))
- A Raspberry Pi shows its model, picture and processor instead of "Unknown". Other ARM boards show their model and processor too. ([#268](https://github.com/jameswyse/fleetfrog/pull/268))
- A machine's memory use no longer counts the ZFS cache, which the system gives back when programs need it. ([#277](https://github.com/jameswyse/fleetfrog/pull/277))

## 1.0.0

### Major Changes

- FleetFrog 1.0 starts with a new PostgreSQL database, so a 0.x installation can't be upgraded. Install it with the [hosting guide](https://github.com/jameswyse/fleetfrog/blob/main/docs/hosting.md), then pair each machine again with the command from **Fleet › Add machine**. Keep the old hub's data until you're happy with the new one. If your old container follows the `latest` tag, pin it first, because it can't start on 1.0. ([#51](https://github.com/jameswyse/fleetfrog/pull/51))

### Minor Changes

- **Fleet** is now the first page. It shows which machines are online and how busy and full they are. Each machine has a page of its own with its hardware, charts, repos, cost and settings. You can group machines and choose their icons. ([#51](https://github.com/jameswyse/fleetfrog/pull/51))
- The agent is now one native program for Linux and Macs with Apple silicon, and no longer needs Node.js. One pasted command installs it, pairs it and starts it. ([#51](https://github.com/jameswyse/fleetfrog/pull/51))
- Find and read your Codex, Claude Code, DeepSeek Harness and Grok Build sessions from every machine. Search their messages and tool calls, and see where a session's time and cost went and which session started which. The agent hides the credentials it recognises before a session leaves the machine. Collection is on by default. To keep a machine's sessions on it, run `fleetfrog deny sessions` there before you pair it. ([#51](https://github.com/jameswyse/fleetfrog/pull/51))
- FleetFrog no longer finds folders or active threads through T3 Code. Add those folders in the machine's settings. Before you archive a checkout, check that no agent is working in it. ([#51](https://github.com/jameswyse/fleetfrog/pull/51))
- See what your agents' work would cost at API list prices by project, machine, model, agent or day, and how much of each Claude, Codex and Grok Build plan you've used. ([#51](https://github.com/jameswyse/fleetfrog/pull/51))

## 0.11.4

### Patch Changes

- Build with pnpm 12.24.0 and refresh runtime dependencies and build tooling. ([#48](https://github.com/jameswyse/fleetfrog/pull/48))

## 0.11.3

### Patch Changes

- Run on Node.js 26.13.1 and refresh runtime dependencies and build tooling. ([#40](https://github.com/jameswyse/fleetfrog/pull/40))

## 0.11.2

### Patch Changes

- Run on Node.js 26.13.0 and refresh runtime dependencies and build tooling. ([#39](https://github.com/jameswyse/fleetfrog/pull/39))
- Show links in the changes `fleetfrog update` lists as plain text, now that changelog entries link to their pull requests. ([#37](https://github.com/jameswyse/fleetfrog/pull/37))

## 0.11.1

No changes in this release.

## 0.11.0

### Patch Changes

- 67a20cd: Report merged and open pull requests for the checked-out branch even in a repository with more than 200 local branches, so its merge is recognised.

## 0.10.3

No changes in this release.

## 0.10.2

### Patch Changes

- ee157f1: Reject TLS certificates issued through the compromised eMudhra CAs. The hub and the TypeScript agent pin Node.js 26.12.1, and the Rust agent uses rustls-webpki 0.103.16 and webpki-roots 1.0.10.

## 0.10.1

### Patch Changes

- 25ee5df: Refresh runtime dependencies, build tooling and the Rust toolchain.

## 0.10.0

### Patch Changes

- b73536a: Stop showing a T3 Code subagent as waiting for you once its run has finished.

## 0.9.0

### Minor Changes

- 91e0ee6: Update T3 Code when the hub asks, through a new t3code tier that's allowed by default. Service installs update with `t3 update`, and desktop apps through the app's own updater. The agent refuses while T3 Code is running a thread.

## 0.8.1

No changes in this release.

## 0.8.0

### Minor Changes

- 2ddf973: Show the disk space macOS can purge as a lighter part of each disk bar, and count it as free, as Finder does.

## 0.7.0

### Patch Changes

- 11bf0a8: Refresh runtime dependencies, build tooling, Node.js and the Rust toolchain.

## 0.6.1

### Patch Changes

- 57cb148: Refresh runtime dependencies and build tooling, including fixes for vulnerable development dependencies.

## 0.6.0

### Minor Changes

- 597b8a7: Discard a checkout's uncommitted changes from its More menu, and choose to discard rather than stash changes when switching branches or removing a worktree. Discarded changes go to Cleanup → Trash, where they can be restored until the Trash is emptied. Discarding needs the cleanup tier. Group actions no longer offer Rescan.

### Patch Changes

- 366cc12: Read T3 Code's threads from `statev2.sqlite`, where T3 Code keeps them from migration 55, so threads and what their agents are doing stay current after T3 Code updates. Machines on an older T3 Code are still read from `state.sqlite`.

## 0.5.3

### Patch Changes

- 015d547: Sign each release's checksums, and check that signature in the install script and before the agent updates itself.
- db83ce2: Run Git with the repository's file system monitor and hooks turned off and with remote helpers such as ext:: disallowed, so a repository on disk can't run programs through the agent. Skip a remote whose name starts with a dash when counting unpushed tags.
- db83ce2: Strip credentials from remote URLs in Git output before it reaches the hub, cap captured output, and download updates to a fresh file name each time.
- 2562d33: The install script downloads only over HTTPS, writes to a fresh file name each time, and runs nothing until the whole script has arrived. Releases also attest SHA256SUMS and install.sh.
- db83ce2: Archive and Trash move only worktrees that still link back to the checkout, and Unarchive puts a worktree back only at a place inside a project folder, so a record written into a repository can't move another folder.

## 0.5.2

No changes in this release.

## 0.5.1

No changes in this release.

## 0.5.0

No changes in this release.

## 0.4.0

No changes in this release.

## 0.3.1

No changes in this release.

## 0.3.0

No changes in this release.

## 0.2.0

No changes in this release.

## 0.1.1

### Patch Changes

- e26d3b3: Add `fleetfrog update`, which asks the hub for its version, lists the agent's changes since the installed version and, once confirmed or with `--yes`, installs that release and restarts the service. Release builds of the agent also update when the hub asks, then restart on the new version.
- 2b33ebe: Add an `update` policy tier, allowed by default, that decides whether the hub may update the agent. `fleetfrog deny update` leaves updates to `fleetfrog update` on the machine. The policy now records denied tiers as well as allowed ones, and the agent writes the default for any tier it hasn't decided into the policy the first time it runs, recording that in the audit log.
- c392fb9: After archiving, unarchiving, trashing, restoring or deleting a checkout, the agent reports all of its linked worktrees where they are now, including ones inside the checkout's folder, in the same report as the checkout. Before, a nested worktree stayed at its old path until the next status pass. Discovery now also lists the linked worktrees of archived checkouts, so a worktree archived inside its checkout no longer disappears.
- 6019bc5: Run a second agent beside the default one on the same machine by naming it with `FLEETFROG_INSTANCE`. A named instance has its own pairing, policy, action log and service.
- 4ce9018: Retry a GitHub repository the agent can't read after a minute, then less often, up to the GitHub interval, and log its error only when it changes. On macOS, the agent's log now moves to `.1` once it passes 1 MB.

## 0.1.0

### Minor Changes

- de5e2e6: Add the agent as a native Rust binary, which needs no Node and uses a fraction of the memory.
- 4674765: Release the agent as prebuilt binaries for Linux and macOS, with a script that installs and updates it.
