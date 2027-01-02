# @fleetfrog/agent

## 2.2.0

### Minor Changes

- Install the Mac app from the command line. On a Mac, the install command now puts FleetFrog in Applications and links the `fleetfrog` command to it, which needs macOS 14 or later. Agents installed without the app keep updating but no longer show a menu bar. ([#990](https://github.com/jameswyse/fleetfrog/pull/990))
- Show how each machine is connected, such as Ethernet or Wi-Fi, as an icon beside its network speed on Fleet. Hover over it for the speed of a wired link, which is also on the machine's page. Machines show it once their agent is updated. ([#1047](https://github.com/jameswyse/fleetfrog/pull/1047))
- Add a **Show folders in the Library** permission, which is off by default. Choose folders with `fleetfrog agent allow library-folders <folder>`, or in **Settings › Agents** on machines that allow management, to let hub admins and their agents read the files in them. ([#1055](https://github.com/jameswyse/fleetfrog/pull/1055))
- Let a coding agent edit your skills draft. Turn on **Allow editing the skills draft** for a client under **Settings › Clients**, and it can add, edit and remove skills and instruction files with the `skills-write`, `skills-remove` and `skills-discard` tools or `fleetfrog skills`. It can ask you to publish but can't publish: the request shows every changed file, and you choose which changes to include. ([#1005](https://github.com/jameswyse/fleetfrog/pull/1005))
- Add an **Install skills and instructions** permission, which is off by default. It keeps the skills, `AGENTS.md` and `CLAUDE.md` you publish in FleetFrog up to date on a machine. ([#995](https://github.com/jameswyse/fleetfrog/pull/995))

### Patch Changes

- List recent resets together at the end of `fleetfrog limits`, newest first, as on the Limits page. ([#988](https://github.com/jameswyse/fleetfrog/pull/988))
- On a Mac, cleaning up a folder no longer fails with "A process is using this folder" when the only thing using it is FleetFrog measuring disk use. ([#1030](https://github.com/jameswyse/fleetfrog/pull/1030))
- Name the clones on the same machine that borrow Git history from a repo before you archive it. Those clones break when the repo moves, and work again if you unarchive it. ([#987](https://github.com/jameswyse/fleetfrog/pull/987))

## 2.1.0

### Minor Changes

- See the largest files and folders that the disk breakdown leaves out. The Disk tab now lists old build folders outside your repos and large temporary files, and a Mac's Time Machine snapshots when its disk is nearly full. Machines that already allow **Show repos** start sending the names of these files and folders once they update. Turn off **Show repos** to stop it. ([#944](https://github.com/jameswyse/fleetfrog/pull/944))

### Patch Changes

- Name the clones on the same machine that borrow Git history from a repo before you move it to the trash or delete it. Those clones break when the repo moves, and work again if you restore it. ([#976](https://github.com/jameswyse/fleetfrog/pull/976))
- Leave out a session that started somewhere else and ran commands in a folder you've left out. After the update, the agent checks earlier sessions again before it sends any more of them. Sessions already on the hub stay there until you delete them. ([#971](https://github.com/jameswyse/fleetfrog/pull/971))
- Keep a `log.txt` that Go didn't write when you clean the Go cache. FleetFrog now asks you to move it first. ([#976](https://github.com/jameswyse/fleetfrog/pull/976))
- Keep the files on a drive or network share that is mounted inside a repo. Deleting a copy permanently, emptying the repos trash and removing a worktree used to delete those files too. FleetFrog now refuses and names the mount, so you can unmount it first. ([#964](https://github.com/jameswyse/fleetfrog/pull/964))
- Keep sessions from folders you leave out on the machine when a Git worktree's main folder can't be identified, or a session moves while it's being sent. ([#959](https://github.com/jameswyse/fleetfrog/pull/959))
- Find T3 Code, `gh` and coding agents in the folders your login shell adds after you choose **Register and start** in the Mac app. ([#962](https://github.com/jameswyse/fleetfrog/pull/962))
- Keep the agent working when you empty or restore a Trash item on a drive that has stopped responding. The action now fails after about 10 seconds instead. ([#964](https://github.com/jameswyse/fleetfrog/pull/964))
- Keep the files on a drive or network share that is mounted inside a repo when you stash or discard changes. Git used to move untracked files off the drive and into the stash. FleetFrog now refuses and names the drive, unless Git ignores its folder. ([#970](https://github.com/jameswyse/fleetfrog/pull/970))

## 2.0.0

### Major Changes

- Remove decisions and results from projects. Updating the hub permanently deletes every decision and result you saved. Problems, Library items and sessions stay. To update the hub, first change its `image` in `compose.yaml` to `ghcr.io/jameswyse/fleetfrog-hub:2`. The Records tab, the buttons for recording a decision, and the ticks and decision marks in the Library are gone, along with the `projects-record` tool, `fleetfrog projects record`, `--earlier`, `--confirmed` and requests to confirm a result. ([#848](https://github.com/jameswyse/fleetfrog/pull/848))

### Minor Changes

- Let agents ask to sync your projects to T3 Code, through MCP or `fleetfrog actions run sync-to-t3-code`. You see every change and approve it before anything is synced. ([#897](https://github.com/jameswyse/fleetfrog/pull/897))
- Add a Windows PC to your fleet, as an experiment. Choose **Add machine** and run the Windows command in PowerShell. The agent reports the PC's details and its CPU, memory and disk use, but not its repos or coding sessions. It runs in the background from when the PC starts, shows a frog near the clock and updates itself with your hub. ([#882](https://github.com/jameswyse/fleetfrog/pull/882))
- Delete one or more saved copies from the shared archive in Archived. CLI and MCP requests need your approval each time. Update the agent on the machine you use to delete them. ([#862](https://github.com/jameswyse/fleetfrog/pull/862))
- Hide a machine's repos from the machine itself with `fleetfrog agent deny repositories`. They leave the dashboard and come back when you allow them again. ([#864](https://github.com/jameswyse/fleetfrog/pull/864))
- Choose from over 4,000 logos for machines, groups and projects, including Apple, FleetFrog and coding agents. Find them by name, abbreviation or category in the dashboard, CLI and MCP. ([#934](https://github.com/jameswyse/fleetfrog/pull/934))
- See your linking code again with `fleetfrog agent files --code`, and unlink a machine with `--unlink`. Machines now save the code, which used to be called the transfer group code. ([#868](https://github.com/jameswyse/fleetfrog/pull/868))
- Manage permissions, leave folders out of AI coding agent sessions and link machines for file transfers in FleetFrog Settings on your Mac. Change hubs, choose whether to start at login or remove the app without losing your settings. Use the current CLI for permission changes because version 1.6 drops the Show repos choice when it saves them. ([#938](https://github.com/jameswyse/fleetfrog/pull/938))
- Install FleetFrog on a Mac with Apple silicon and macOS 14 or later by dragging it to Applications. Choose what to share, then approve the Mac in your browser or use a pairing code. Reconnecting keeps the machine's history and shows who receives its coding sessions. If you already run the agent, switch to the app without pairing again or keep using the command line. ([#938](https://github.com/jameswyse/fleetfrog/pull/938))
- Rename the existing cleanup permission to Clean up repos and package caches. With Show repos and cleanup both on, a compatible hub can ask the agent to prune the pnpm store or clear the Go build cache. ([#869](https://github.com/jameswyse/fleetfrog/pull/869))
- Add a Windows PC that already has `fleetfrog.exe` without a pairing code. Run `.\fleetfrog.exe agent install` with your hub's address, then approve the PC in your browser. ([#902](https://github.com/jameswyse/fleetfrog/pull/902))
- Protect file transfers against future quantum computers. New linking codes use ML-DSA-65, and every transfer now requires hybrid X25519 and ML-KEM-768 key exchange. Machines you've already linked keep working. Update a machine before linking it with a new code. ([#868](https://github.com/jameswyse/fleetfrog/pull/868))
- Add a computer to Fleet with the hub's address instead of a pairing code. Run `fleetfrog agent pair https://hub.example.com` on it, then approve it in the browser that opens. Update the hub before the agent. If a proxy with its own sign-in protects your hub, let `/pair/browser` through it. ([#858](https://github.com/jameswyse/fleetfrog/pull/858))
- Machines now check the hub with an ML-DSA-65 certificate, which is designed to resist quantum computers. Machines you've already added switch by themselves once you update the hub and their agent. [How FleetFrog protects your data](https://github.com/jameswyse/fleetfrog/blob/main/docs/security.md) explains what else is covered. ([#893](https://github.com/jameswyse/fleetfrog/pull/893))
- The agent now installs an update only if the release has an ML-DSA-87 signature as well as an Ed25519 one. ML-DSA-87 is designed to resist quantum computers. ([#870](https://github.com/jameswyse/fleetfrog/pull/870))
- Choose whether FleetFrog can sync projects to T3 Code on each machine. It's off until you turn it on in **Settings › Agents** or run `fleetfrog agent allow t3-projects`. ([#865](https://github.com/jameswyse/fleetfrog/pull/865))

### Patch Changes

- Sync to T3 Code can archive old projects with unfinished threads or custom settings. The Projects toolbar uses a compact sync icon. ([#924](https://github.com/jameswyse/fleetfrog/pull/924))
- Save and find Library files in nested folders, comment on versions and preview a batch of changes from the command line or an MCP client. ([#911](https://github.com/jameswyse/fleetfrog/pull/911))
- Measure pnpm stores and Go build caches in Repos → Clean up. Review a cache before pruning or clearing it. CLI and MCP clients need your approval for each cache on each machine. ([#903](https://github.com/jameswyse/fleetfrog/pull/903))
- Say where to find the current linking code when one doesn't work. ([#906](https://github.com/jameswyse/fleetfrog/pull/906))
- Keep showing T3 Code limits and thread titles after T3 Code updates itself. ([#897](https://github.com/jameswyse/fleetfrog/pull/897))
- Stop reporting which coding agents a machine has, and its T3 Code version, when you turn Sessions off there. ([#864](https://github.com/jameswyse/fleetfrog/pull/864))
- Quit FleetFrog from General settings on a Mac to take it offline without changing Start at login. ([#943](https://github.com/jameswyse/fleetfrog/pull/943))
- Name each machine permission by what it does, such as Perform Git actions and Let the hub update FleetFrog, and say more plainly what it allows and what can't be undone. The words you use in commands stay the same. ([#857](https://github.com/jameswyse/fleetfrog/pull/857))
- Say that hub admins can change a machine's excluded and shared folders, not only see them, when you let them manage its permissions. ([#901](https://github.com/jameswyse/fleetfrog/pull/901))
- Remove the running process count from machine details and the `machines-list` tool. It included idle coding agents and background helpers. ([#861](https://github.com/jameswyse/fleetfrog/pull/861))
- With Repos off, the agent skips Git and GitHub checks and no longer suggests repository folders when pairing. ([#932](https://github.com/jameswyse/fleetfrog/pull/932))

## 1.6.0

### Patch Changes

- Skip Claude Code's saved tool results when checking for new sessions. ([#839](https://github.com/jameswyse/fleetfrog/pull/839))
- List transfer folders without creating a group or showing its code. Keep file modification times when restoring a shared archive. ([#844](https://github.com/jameswyse/fleetfrog/pull/844))
- Show the whole Claude Code request when it mentions a skill partway through, and count the skill as loaded. ([#845](https://github.com/jameswyse/fleetfrog/pull/845))
- Folders already allowed for sending now include hidden files, `.env`, key files and files Git ignores. FleetFrog skips Git metadata, recognised build folders and links. Coding agents can see each machine's ID and allowed folders. ([#842](https://github.com/jameswyse/fleetfrog/pull/842))
- Recheck session logs rewritten in place even when the size and modification time stay the same. ([#840](https://github.com/jameswyse/fleetfrog/pull/840))
- Correct Claude Code token and cost estimates for cache writes, compacted messages and subagent responses. ([#841](https://github.com/jameswyse/fleetfrog/pull/841))

## 1.5.0

### Minor Changes

- Ask to clear build files from copies or worktrees through the CLI or MCP. One approval covers all selected folders and keeps the code. ([#718](https://github.com/jameswyse/fleetfrog/pull/718))
- Let CLI and MCP clients list the Library Trash, check storage and find missing files. Clients that already have editing access can now move items and versions to the Trash, where FleetFrog deletes them after 30 days unless you restore them. Editors can also restore items and versions, rename folders containing trashed items and cancel their own uploads. Immediate erasure still needs the owner's approval. ([#767](https://github.com/jameswyse/fleetfrog/pull/767))
- Let CLI and MCP clients read earlier records, link decisions to messages, edit and separate problems, and organise projects. Owners approve requests to dismiss or reopen problems, delete project groups and move sessions. ([#752](https://github.com/jameswyse/fleetfrog/pull/752))
- Let CLI and MCP clients inspect session outlines, saves, edits and usage, compare Insights reports and check skill loads. Clients with session access across all projects can request fresh plan limits. ([#761](https://github.com/jameswyse/fleetfrog/pull/761))
- Let clients change display preferences and ask you to review account changes, client access and project results through MCP or the CLI. ([#684](https://github.com/jameswyse/fleetfrog/pull/684))
- Let admins review requests to manage users, change sign-in, pair machines and start or stop session collection through MCP or the CLI. ([#692](https://github.com/jameswyse/fleetfrog/pull/692))
- Let admins review connection and backup changes requested through MCP or the CLI. Enter credentials and view backup keys only on the signed-in dashboard. ([#677](https://github.com/jameswyse/fleetfrog/pull/677))
- Back up automatically to a mounted drive or NAS, an S3 bucket or both. Check each copy in Settings › Backups and retry a failed destination separately. ([#725](https://github.com/jameswyse/fleetfrog/pull/725))
- Browse Docker containers by Compose project across machines, see which images, volumes and networks they use, and give a CLI or MCP client read access. Docker inventory is off by default. Run `fleetfrog agent allow containers` on each machine to turn it on. ([#751](https://github.com/jameswyse/fleetfrog/pull/751))
- Let admins review and delete stopped containers and unused Docker images, networks and volumes. Machines and clients need separate clean-up access. Each client request and each volume needs its own approval. ([#799](https://github.com/jameswyse/fleetfrog/pull/799))
- Let admins start, stop and restart Docker containers and Compose projects from the dashboard, CLI and MCP. Each machine and client needs separate permission to control containers. ([#782](https://github.com/jameswyse/fleetfrog/pull/782))
- Check for Docker image updates daily and on request on machines that allow container collection and control. Filter containers with updates in the dashboard, CLI and MCP. ([#804](https://github.com/jameswyse/fleetfrog/pull/804))
- Let admins follow Docker logs in the dashboard and read recent output through the CLI and MCP. The dashboard shows where output was shortened, lets you load earlier lines and keeps your place when a machine reconnects. Logs require container control on the machine and for the client. ([#787](https://github.com/jameswyse/fleetfrog/pull/787))
- Review and update a single Compose service from Containers. Keep its volumes and require approval before a client can replace or restore the service. ([#805](https://github.com/jameswyse/fleetfrog/pull/805))
- Send files and folders between machines from Fleet, the CLI or MCP. Transfers use end-to-end encryption and need permission on both machines. ([#785](https://github.com/jameswyse/fleetfrog/pull/785))

  An admin's existing clients with **All projects** and **Allow repo and machine actions** can send files between the folders you enable. Replacing files needs your approval in Fleet.

- Collect Antigravity sessions from T3 Code and from Antigravity's editor, as well as from its command line. ([#731](https://github.com/jameswyse/fleetfrog/pull/731))
- Settings opens on a new About page with your FleetFrog version, details of your installation and links to the guide, the release notes and where to report a problem. Read the same details with `fleetfrog settings about` or through MCP. ([#728](https://github.com/jameswyse/fleetfrog/pull/728))
- Check for updates from the account menu, **Settings › About**, `fleetfrog settings updates` or MCP. The daily check for new versions now asks fleetfrog.dev instead of GitHub. So that we can count how many hubs are in use, it sends the hub's version, roughly how old the hub is and whether it's the first check this week or month. It sends no ID, names or usage. To turn the daily check off, set `FLEETFROG_CHECK_FOR_RELEASES` to `false`. [What the check sends](https://github.com/jameswyse/fleetfrog/blob/main/docs/hosting.md#turn-off-the-check-for-new-versions) has the details. ([#729](https://github.com/jameswyse/fleetfrog/pull/729))
- Click the frog in your Mac's menu bar to check the Mac's connection, CPU, memory and disk. Compare and refresh plan limits without closing the menu. Tick a provider in Settings to see how much of its weekly limit is left beside the frog. Hide the frog in the Mac's settings, in the menu or with `fleetfrog agent menu-bar hide`. Run `fleetfrog agent menu-bar show` to bring it back. ([#733](https://github.com/jameswyse/fleetfrog/pull/733))
- See when a Mac's agent is measuring disk use or clearing build files. The frog hops, and its menu says what it's doing. ([#745](https://github.com/jameswyse/fleetfrog/pull/745))
- See GitHub Actions runner minutes and costs by repo, runner and day in Usage, the CLI and MCP. Admins need GitHub billing access. If GitHub can't confirm access, opening an Actions link shows an error. ([#779](https://github.com/jameswyse/fleetfrog/pull/779))
- Alert admins about nearly full disks, offline servers, expiring keys, failed backups and integrations that stop working, even with no dashboard open. Read the alerts with `fleetfrog alerts` or the `alerts-list` tool. ([#732](https://github.com/jameswyse/fleetfrog/pull/732))
- Get a notification on your Mac when an alert starts. Turn on **Alert notifications** in the menu bar's settings, then click a notification to open its alert. ([#738](https://github.com/jameswyse/fleetfrog/pull/738))
- Get a notification on your Mac when a plan limit resets, on time or early. Turn on **Limit reset notifications** in the menu bar's settings. Notifications skip limits shorter than a day. ([#748](https://github.com/jameswyse/fleetfrog/pull/748))
- Admins can see their alerts in a Mac's menu bar. The frog turns yellow until you open the menu, and choosing an alert opens it on the dashboard. ([#734](https://github.com/jameswyse/fleetfrog/pull/734))
- Merge duplicate problems from the dashboard, CLI or MCP. Both IDs keep working, and you can separate the original reports again. ([#701](https://github.com/jameswyse/fleetfrog/pull/701))
- See active and past alerts on a new Alerts page, and dismiss the ones you don't need to act on. Agents can dismiss alerts too, and `fleetfrog alerts --past` includes the ones that have ended. ([#735](https://github.com/jameswyse/fleetfrog/pull/735))
- Choose which services appear first on a project from Resources, the CLI or MCP. ([#701](https://github.com/jameswyse/fleetfrog/pull/701))
- Give problems a short title and an optional description. Search descriptions and add missing details when reporting a problem again. ([#763](https://github.com/jameswyse/fleetfrog/pull/763))
- Add short updates to problems in the dashboard, CLI and MCP. Writers can edit and delete their own updates. Merging problems keeps both sets of updates in order. ([#773](https://github.com/jameswyse/fleetfrog/pull/773))
- Browse, fix and merge problems across projects in Projects › Problems. Search and filter problems by status and sort them by reports or recency in the dashboard, CLI and MCP. ([#750](https://github.com/jameswyse/fleetfrog/pull/750))
- See when each plan limit reset, whether it came early and how much was left, under **Recent resets** on the Limits page. Agents get the same record from `limits-show`, and so does `fleetfrog limits show`. ([#740](https://github.com/jameswyse/fleetfrog/pull/740))
- Review ignored files before deleting worktrees in Repos → Clean up. If any change after review, FleetFrog keeps that worktree and continues with the others. You can close the review while removals finish. ([#695](https://github.com/jameswyse/fleetfrog/pull/695))
- Find sessions in the dashboard, CLI and MCP even if you remember the words in a different order. When the exact phrase finds nothing, FleetFrog looks for all the words in one entry. ([#688](https://github.com/jameswyse/fleetfrog/pull/688))
- Archive a repo on a shared drive and restore it on another machine from Repos, the CLI or MCP. Review generated folders before saving. FleetFrog checks the copy and Git bundle before moving the original to Trash on its own disk. ([#784](https://github.com/jameswyse/fleetfrog/pull/784))
- The Mac agent and the FleetFrog menu bar app are now signed with an Apple Developer ID and notarised, so macOS recognises each new version as the same program. If you gave the agent Full Disk Access, allow it once more after this update. ([#747](https://github.com/jameswyse/fleetfrog/pull/747))
- Turn an alert off for one disk, machine or integration, or everywhere, from its menu on the Alerts page or in **Settings › Alerts**. Agents can turn alerts off and on too. ([#736](https://github.com/jameswyse/fleetfrog/pull/736))

### Patch Changes

- Update the count of commits only on this machine when a shallow clone gains more history. ([#800](https://github.com/jameswyse/fleetfrog/pull/800))
- Moving a repo copy to the Trash with its caches needs no approval. Deleting those caches at the same time needs your approval. Update the machine's agent first so it can check the cache folders and their sizes before deleting them. ([#793](https://github.com/jameswyse/fleetfrog/pull/793))
- On Linux, name the mount that prevents Clean up from removing a worktree. ([#707](https://github.com/jameswyse/fleetfrog/pull/707))
- Chart GPU use for the last hour, day or week and include it in machine history and prompt timelines when the agent reports it. ([#759](https://github.com/jameswyse/fleetfrog/pull/759))
- Keep earlier runs in session activity when a Kimi Code subagent resumes. ([#700](https://github.com/jameswyse/fleetfrog/pull/700))
- Show which Docker items were deleted, which were left and which still need checking after a clean-up request. Let admins know if Docker refuses a deletion after they leave the page. ([#803](https://github.com/jameswyse/fleetfrog/pull/803))
- Show the share of prompt tokens read from cache in Usage, CSV exports, the CLI and MCP. ([#815](https://github.com/jameswyse/fleetfrog/pull/815))
- Warn about a disk at 90% full only when it has under 100 GB free, or at 97% full whatever its size. ([#732](https://github.com/jameswyse/fleetfrog/pull/732))
- Renew access automatically for new MCP and CLI sign-ins. Existing sign-ins and tokens created in Settings keep working. ([#701](https://github.com/jameswyse/fleetfrog/pull/701))
- Show GitHub Actions results for private pull requests when GitHub withholds checks. Explain which token needs read access to Actions. ([#827](https://github.com/jameswyse/fleetfrog/pull/827))
- Show who last reported a problem when the linked session belongs to an earlier report. Use the current machine name in Library rows and item details after a rename. When the CLI renews access on a paired machine, fill in missing machine names on earlier saves, archives and project records from that sign-in. ([#829](https://github.com/jameswyse/fleetfrog/pull/829))
- Show the installed Grok version when the npm launcher uses a custom `GROK_HOME`. ([#700](https://github.com/jameswyse/fleetfrog/pull/700))
- List cloud sandboxes from the CLI and MCP with an admin's settings access, even when Fleet is closed. Keep Boat costs in the right billing month when a sandbox stops around midnight. ([#714](https://github.com/jameswyse/fleetfrog/pull/714))
- From the CLI or MCP, measure repo copies, create a missing configured folder, stash tracked changes when switching branches and look through older alerts. ([#778](https://github.com/jameswyse/fleetfrog/pull/778))

  Clients with repo and machine access can filter Git and machine activity. An admin's clients with those permissions plus settings and session access across all projects can read the full audit log. This includes clients you've already connected.

- Let a machine opt in to dashboard permission changes when pairing, from the Mac menu bar or with `fleetfrog agent allow management`. Management starts off. ([#821](https://github.com/jameswyse/fleetfrog/pull/821))
- Show total CPU cores, memory and disk space on Fleet and in the CLI and MCP. Exclude individual machines in Settings. ([#768](https://github.com/jameswyse/fleetfrog/pull/768))
- Show the account number from the Mac menu in limit reset notifications when a provider has several accounts. ([#765](https://github.com/jameswyse/fleetfrog/pull/765))
- Let each machine limit new clones to selected remote hosts and destination folders. ([#711](https://github.com/jameswyse/fleetfrog/pull/711))
- Use less CPU when scanning repositories and calculating file checksums. ([#777](https://github.com/jameswyse/fleetfrog/pull/777))
- Explain how to update project links after a GitHub repo changes owners. ([#775](https://github.com/jameswyse/fleetfrog/pull/775))
- From this version on, agents keep the working version if an update crashes or the computer restarts before the new agent has stayed connected for two minutes. Fleet shows why and waits for you to retry. ([#694](https://github.com/jameswyse/fleetfrog/pull/694))
- Keep local commit warnings visible when Local work is hidden. Show GitHub reading times below the pull requests so updates leave the list in place. Wrap reviewer names and pull request details in narrow terminals. ([#820](https://github.com/jameswyse/fleetfrog/pull/820))
- Sort pull requests by the latest update, see who reviewed them and show comment counts. Keep the merge state when GitHub withholds checks. ([#812](https://github.com/jameswyse/fleetfrog/pull/812))
- See which pull requests need a review or are ready to merge, compare changes and open the latest session in a checkout. Choose columns, row height and grouping by repo in Pull requests. ([#764](https://github.com/jameswyse/fleetfrog/pull/764))
- Show failed Antigravity commands in Sessions and Insights when the log records a non-zero exit code. ([#766](https://github.com/jameswyse/fleetfrog/pull/766))
- Show Docker storage totals and review stopped containers and unused resources across machines in one clean-up window. Stopped containers, volumes and images without a confirmed registry source start unselected. ([#816](https://github.com/jameswyse/fleetfrog/pull/816))
- Correct the CLI help, MCP guide, tool descriptions and website instructions for Git, sessions and client permissions. ([#706](https://github.com/jameswyse/fleetfrog/pull/706))
- Show the app and machine an agent reported when FleetFrog can't link a Library save, archive, decision, result or problem to a session. The Library machine filter includes these saves. ([#824](https://github.com/jameswyse/fleetfrog/pull/824))
- Show failed and interrupted replies and link forks to their original sessions when the tool records them. This now works with Claude, Codex, DeepSeek Harness, Kimi Code, OpenCode, Antigravity and ZCode. DeepSeek Harness records the source of side conversations and some older forks. ([#700](https://github.com/jameswyse/fleetfrog/pull/700))
- When a text search finds no sessions, the CLI in a terminal and MCP suggest trying two more short phrases with different wording. If you used filters, the CLI also suggests removing them. ([#770](https://github.com/jameswyse/fleetfrog/pull/770))
- Give shared archive reviews more time in the CLI, offer local setup when a shared review fails and refresh Archived when a copy arrives. Repos now shows copies restored to a path starting with `~/` without a manual rescan. ([#786](https://github.com/jameswyse/fleetfrog/pull/786))
- Shorten Claude Code to Claude and Grok Build to Grok. ([#741](https://github.com/jameswyse/fleetfrog/pull/741))
- Show which GitHub repos changed owners on Pull requests and how to update their remotes. ([#771](https://github.com/jameswyse/fleetfrog/pull/771))
- Count cached input once in ZCode requests that have no token counts on the reply. ([#700](https://github.com/jameswyse/fleetfrog/pull/700))
- Warn when a parent folder still shares files after access changes. Check client permissions at approval and defer automatic updates until transfers finish. If the connection drops when you send files, you can still track or cancel the transfer once you reconnect. If it never started, FleetFrog shows the review again. ([#789](https://github.com/jameswyse/fleetfrog/pull/789))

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
