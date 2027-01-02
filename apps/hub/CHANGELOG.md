# @fleetfrog/hub

## 2.2.0

### Minor Changes

- Update imported skills. FleetFrog checks each imported skill's repository about once a day and marks the skill **Update** when its files there have changed. Open the skill, choose **Review update** to read the changes, then **Add update to draft**. FleetFrog combines your own edits with the update, and you choose what to keep where you and the repository changed the same lines or the same file that isn't text. ([#1035](https://github.com/jameswyse/fleetfrog/pull/1035))
- Keep skills, `AGENTS.md` and `CLAUDE.md` on the hub as published versions with one draft. A client that can read **All projects**, including one you connected earlier, can read them and their unpublished changes. ([#994](https://github.com/jameswyse/fleetfrog/pull/994))
- Let a coding agent edit your skills draft. Turn on **Allow editing the skills draft** for a client under **Settings › Clients**, and it can add, edit and remove skills and instruction files with the `skills-write`, `skills-remove` and `skills-discard` tools or `fleetfrog skills`. It can ask you to publish but can't publish: the request shows every changed file, and you choose which changes to include. ([#1005](https://github.com/jameswyse/fleetfrog/pull/1005))
- Import skills from a GitHub repository. On **Skills**, choose **Add**, then **Import from GitHub**, enter a repository and tick the skills to copy into your draft. Each one records the repository and commit it came from. ([#1020](https://github.com/jameswyse/fleetfrog/pull/1020))
- Alert when the database's indexes are out of date. PostgreSQL sorts text by rules from its operating system, and a newer image can change them under indexes that were built with the old ones. The alert links to the steps that rebuild them, and `compose.yaml` now names the PostgreSQL image's Debian release so new installs don't move to another by themselves. To do the same on an existing install, change `postgres:18` to `postgres:18-trixie` in your `compose.yaml`. ([#1013](https://github.com/jameswyse/fleetfrog/pull/1013))

### Patch Changes

- Sync the other projects to T3 Code when one has changed since you opened the page. FleetFrog used to skip the whole computer. ([#984](https://github.com/jameswyse/fleetfrog/pull/984))
- Stop the database writing temporary files to disk each time a long session's tool calls are prepared or a much-copied session's threads are matched. A hub with long sessions now writes far less to its disk. ([#1004](https://github.com/jameswyse/fleetfrog/pull/1004))
- Correct Antigravity resets that Usage already lists as early when they came on time. The upgrade records them as due when their period began. ([#1033](https://github.com/jameswyse/fleetfrog/pull/1033))
- Stop calling a reset early when the provider clears the use hours after the limit's new period began. Usage listed Antigravity's weekly reset as "7 days early", and the Mac menu bar and phone notification called it a nice surprise. ([#1032](https://github.com/jameswyse/fleetfrog/pull/1032))
- Stop reading every session from the database every two seconds while a session's upload is unfinished. The hub now uses less CPU while idle. ([#1037](https://github.com/jameswyse/fleetfrog/pull/1037))
- Leave a file alone when the Library's record of it points outside the Library's folder. A damaged database could otherwise make the hourly clean-up delete other files. Archived items recorded as replacing each other no longer stall the Library. ([#1001](https://github.com/jameswyse/fleetfrog/pull/1001))
- Stop reading every session from the database every two seconds while nothing is waiting to be counted or described. An idle hub now does far less database work. ([#1003](https://github.com/jameswyse/fleetfrog/pull/1003))
- Name the clones on the same machine that borrow Git history from a repo before you archive it. Those clones break when the repo moves, and work again if you unarchive it. ([#987](https://github.com/jameswyse/fleetfrog/pull/987))
- In the iPhone, iPad and Android apps, list pinned files and folders first, then other folders, then other files. ([#985](https://github.com/jameswyse/fleetfrog/pull/985))
- A session whose log was deleted from the computer before FleetFrog collected all of it now shows as Ended short, and the hub stops waiting for the rest. ([#1054](https://github.com/jameswyse/fleetfrog/pull/1054))

## 2.1.0

### Minor Changes

- See what filled a disk. When a machine's main disk is nearly full, the alert now names the category or folder that grew most since the disk last had space. ([#956](https://github.com/jameswyse/fleetfrog/pull/956))
- Let agents set or reset a Library item's icon with library-organize, and undo it like a rename. ([#952](https://github.com/jameswyse/fleetfrog/pull/952))
- Get ready to organise the Library from the FleetFrog app. When you connect a phone or tablet, the sign-in page now says that the app can comment on Library items, edit their details and move them, including to the Archive or Trash. Ones you connected earlier can still only read until you connect them again. ([#974](https://github.com/jameswyse/fleetfrog/pull/974))
- See the largest files and folders that the disk breakdown leaves out. The Disk tab now lists old build folders outside your repos and large temporary files, and a Mac's Time Machine snapshots when its disk is nearly full. Machines that already allow **Show repos** start sending the names of these files and folders once they update. Turn off **Show repos** to stop it. ([#944](https://github.com/jameswyse/fleetfrog/pull/944))
- Send compatible mobile apps the symbol, logo or upload chosen for a machine. ([#967](https://github.com/jameswyse/fleetfrog/pull/967))

### Patch Changes

- Name the clones on the same machine that borrow Git history from a repo before you move it to the trash or delete it. Those clones break when the repo moves, and work again if you restore it. ([#976](https://github.com/jameswyse/fleetfrog/pull/976))
- Keep archived files when you delete the folder they came from. They used to leave the Archive with the folder, and were permanently deleted along with it. Files in a folder that's still in the Trash are back in the Archive after this update. When you permanently delete a folder, FleetFrog tells you how many archived items stay. ([#960](https://github.com/jameswyse/fleetfrog/pull/960))
- Mark hidden characters in the details you review before you update a service. Revoking a client now stops a file transfer it started. A Library file shows its own name, not the folder it was uploaded in, and turning off **Show repos** on a computer also hides its repos from the last disk measurement. ([#973](https://github.com/jameswyse/fleetfrog/pull/973))
- Let `fleetfrog library organize --undo` put back a file moved to the Trash from an archived folder. ([#972](https://github.com/jameswyse/fleetfrog/pull/972))
- Load the Library's author filter faster when your sessions hold many saves. ([#963](https://github.com/jameswyse/fleetfrog/pull/963))

## 2.0.0

### Major Changes

- Remove decisions and results from projects. Updating the hub permanently deletes every decision and result you saved. Problems, Library items and sessions stay. To update the hub, first change its `image` in `compose.yaml` to `ghcr.io/jameswyse/fleetfrog-hub:2`. The Records tab, the buttons for recording a decision, and the ticks and decision marks in the Library are gone, along with the `projects-record` tool, `fleetfrog projects record`, `--earlier`, `--confirmed` and requests to confirm a result. ([#848](https://github.com/jameswyse/fleetfrog/pull/848))

### Minor Changes

- Let agents ask to sync your projects to T3 Code, through MCP or `fleetfrog actions run sync-to-t3-code`. You see every change and approve it before anything is synced. ([#897](https://github.com/jameswyse/fleetfrog/pull/897))
- Add a Windows PC to your fleet, as an experiment. Choose **Add machine** and run the Windows command in PowerShell. The agent reports the PC's details and its CPU, memory and disk use, but not its repos or coding sessions. It runs in the background from when the PC starts, shows a frog near the clock and updates itself with your hub. ([#882](https://github.com/jameswyse/fleetfrog/pull/882))
- Measure pnpm stores and Go build caches in Repos → Clean up. Review a cache before pruning or clearing it. CLI and MCP clients need your approval for each cache on each machine. ([#903](https://github.com/jameswyse/fleetfrog/pull/903))
- Delete one or more saved copies from the shared archive in Archived. CLI and MCP requests need your approval each time. Update the agent on the machine you use to delete them. ([#862](https://github.com/jameswyse/fleetfrog/pull/862))
- Hide a machine's repos from the machine itself with `fleetfrog agent deny repositories`. They leave the dashboard and come back when you allow them again. ([#864](https://github.com/jameswyse/fleetfrog/pull/864))
- Choose from over 4,000 logos for machines, groups and projects, including Apple, FleetFrog and coding agents. Find them by name, abbreviation or category in the dashboard, CLI and MCP. ([#934](https://github.com/jameswyse/fleetfrog/pull/934))
- Install FleetFrog on a Mac with Apple silicon and macOS 14 or later by dragging it to Applications. Choose what to share, then approve the Mac in your browser or use a pairing code. Reconnecting keeps the machine's history and shows who receives its coding sessions. If you already run the agent, switch to the app without pairing again or keep using the command line. ([#938](https://github.com/jameswyse/fleetfrog/pull/938))
- Choose from 56 device drawings for machines, groups and projects. Find them by name or use terms such as Wi-Fi, storage and smart home. ([#937](https://github.com/jameswyse/fleetfrog/pull/937))
- Add a computer to Fleet with the hub's address instead of a pairing code. Run `fleetfrog agent pair https://hub.example.com` on it, then approve it in the browser that opens. Update the hub before the agent. If a proxy with its own sign-in protects your hub, let `/pair/browser` through it. ([#858](https://github.com/jameswyse/fleetfrog/pull/858))
- Improve Library browsing with linked folder paths, pinned items first, sortable list headings, column icons, and more column choices. Open files in a standalone tab and go directly to a project from its folder. ([#916](https://github.com/jameswyse/fleetfrog/pull/916))
- Machines now check the hub with an ML-DSA-65 certificate, which is designed to resist quantum computers. Machines you've already added switch by themselves once you update the hub and their agent. [How FleetFrog protects your data](https://github.com/jameswyse/fleetfrog/blob/main/docs/security.md) explains what else is covered. ([#893](https://github.com/jameswyse/fleetfrog/pull/893))
- Sync your projects to T3 Code, with their names, icons and folders. Choose **Sync to T3 Code** in Projects to see every change first, then apply the ones you want. ([#884](https://github.com/jameswyse/fleetfrog/pull/884))
- Choose whether FleetFrog can sync projects to T3 Code on each machine. It's off until you turn it on in **Settings › Agents** or run `fleetfrog agent allow t3-projects`. ([#865](https://github.com/jameswyse/fleetfrog/pull/865))

### Patch Changes

- Sync to T3 Code can archive old projects with unfinished threads or custom settings. The Projects toolbar uses a compact sync icon. ([#924](https://github.com/jameswyse/fleetfrog/pull/924))
- Save and find Library files in nested folders, comment on versions and preview a batch of changes from the command line or an MCP client. ([#911](https://github.com/jameswyse/fleetfrog/pull/911))
- Retry opening a Library item when the network reconnects. Choosing Try again after an offline start now keeps the item open in T3 Code. ([#896](https://github.com/jameswyse/fleetfrog/pull/896))
- Let the mobile apps distinguish a disconnected device from an expired sign-in. ([#887](https://github.com/jameswyse/fleetfrog/pull/887))
- Wait for the agent downloads on GitHub before offering updates from a hub built from source. ([#859](https://github.com/jameswyse/fleetfrog/pull/859))
- Stream live machine readings to mobile apps and show connected sandboxes to administrators. ([#880](https://github.com/jameswyse/fleetfrog/pull/880))
- Wait for the agent downloads and signatures before starting updates. ([#914](https://github.com/jameswyse/fleetfrog/pull/914))
- Stop reporting which coding agents a machine has, and its T3 Code version, when you turn Sessions off there. ([#864](https://github.com/jameswyse/fleetfrog/pull/864))
- Find Library files by who saved them. Add comments to files and folders, keep track of the version each comment refers to and review requests from agents to delete someone else's comment. ([#908](https://github.com/jameswyse/fleetfrog/pull/908))
- Include each repository's saved purpose on mobile project pages. When the app reconnects for live readings, tell it if the owner disconnected the device. ([#905](https://github.com/jameswyse/fleetfrog/pull/905))
- Keep the session timeline and prompt totals available while the hub updates the recording. ([#892](https://github.com/jameswyse/fleetfrog/pull/892))
- Rename the existing cleanup permission to Clean up repos and package caches. With Show repos and cleanup both on, a compatible hub can ask the agent to prune the pnpm store or clear the Go build cache. ([#869](https://github.com/jameswyse/fleetfrog/pull/869))
- Remove the option to pause the frog on the page shown while FleetFrog can't be reached. ([#922](https://github.com/jameswyse/fleetfrog/pull/922))
- Show the whole file name for a Library item with one file, such as `Bed report.md`. Two items in the same folder can't share a name, so a second one gets a number. ([#908](https://github.com/jameswyse/fleetfrog/pull/908))
- Approving a Windows PC in your browser no longer asks about repos or coding sessions, which a PC can't send. If a PC takes over a machine that sent them, both turn off, so they can't start by themselves later. ([#902](https://github.com/jameswyse/fleetfrog/pull/902))
- Name each machine permission by what it does, such as Perform Git actions and Let the hub update FleetFrog, and say more plainly what it allows and what can't be undone. The words you use in commands stay the same. ([#857](https://github.com/jameswyse/fleetfrog/pull/857))
- Update the WebSocket dependency shipped with the hub. ([#907](https://github.com/jameswyse/fleetfrog/pull/907))
- Remove the running process count from machine details and the `machines-list` tool. It included idle coding agents and background helpers. ([#861](https://github.com/jameswyse/fleetfrog/pull/861))
- Open the Library's Archive and Trash as folders at the end of Folders. Both have the same search, sorting, view options and menus as the rest of the Library, and each stays hidden while it's empty. Screen readers now say what kind of file each row is in compact lists and on phones. ([#941](https://github.com/jameswyse/fleetfrog/pull/941))
- Download any Library folder as a zip from its menu. ([#913](https://github.com/jameswyse/fleetfrog/pull/913))
- Show more kinds of hidden characters when you review an approval, so two names that look the same can't be mistaken for each other. Emoji stay as they are. ([#897](https://github.com/jameswyse/fleetfrog/pull/897))
- Keep phones and tablets signed in for 30 days after the app last connects. ([#874](https://github.com/jameswyse/fleetfrog/pull/874))
- Let mobile apps compare usage by date, project or model and read plan limits separately. ([#878](https://github.com/jameswyse/fleetfrog/pull/878))
- Choose devices, symbols, logos and uploaded images for machines, Fleet groups, project groups and projects. ([#925](https://github.com/jameswyse/fleetfrog/pull/925))
- Serve the read-only Library to compatible mobile apps. ([#915](https://github.com/jameswyse/fleetfrog/pull/915))
- Speed up matching messages between sessions on hubs with large histories. ([#871](https://github.com/jameswyse/fleetfrog/pull/871))
- Page through a project's repositories, problems and workarounds on mobile, and filter pull requests before loading a page. ([#881](https://github.com/jameswyse/fleetfrog/pull/881))

## 1.6.0

### Minor Changes

- Add a read-only API at `/mobile/v1` for fleet status, usage, sessions, projects and pull requests. Approve each connection in the browser and revoke it under Connected devices in your profile. ([#835](https://github.com/jameswyse/fleetfrog/pull/835))

### Patch Changes

- Load GitHub Actions usage a month at a time. Recheck denied billing access after five minutes and show where to grant it on GitHub. ([#844](https://github.com/jameswyse/fleetfrog/pull/844))
- Show the whole Claude Code request when it mentions a skill partway through, and count the skill as loaded. ([#845](https://github.com/jameswyse/fleetfrog/pull/845))
- Folders already allowed for sending now include hidden files, `.env`, key files and files Git ignores. FleetFrog skips Git metadata, recognised build folders and links. Coding agents can see each machine's ID and allowed folders. ([#842](https://github.com/jameswyse/fleetfrog/pull/842))
- Link delegated sessions to the agent that sent the request, even when the app changes its introduction or records only the end. ([#843](https://github.com/jameswyse/fleetfrog/pull/843))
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

- Settings opens on a new About page with your FleetFrog version, details of your installation and links to the guide, the release notes and where to report a problem. Read the same details with `fleetfrog settings about` or through MCP. ([#728](https://github.com/jameswyse/fleetfrog/pull/728))
- Check for updates from the account menu, **Settings › About**, `fleetfrog settings updates` or MCP. The daily check for new versions now asks fleetfrog.dev instead of GitHub. So that we can count how many hubs are in use, it sends the hub's version, roughly how old the hub is and whether it's the first check this week or month. It sends no ID, names or usage. To turn the daily check off, set `FLEETFROG_CHECK_FOR_RELEASES` to `false`. [What the check sends](https://github.com/jameswyse/fleetfrog/blob/main/docs/hosting.md#turn-off-the-check-for-new-versions) has the details. ([#729](https://github.com/jameswyse/fleetfrog/pull/729))
- Click the frog in your Mac's menu bar to check the Mac's connection, CPU, memory and disk. Compare and refresh plan limits without closing the menu. Tick a provider in Settings to see how much of its weekly limit is left beside the frog. Hide the frog in the Mac's settings, in the menu or with `fleetfrog agent menu-bar hide`. Run `fleetfrog agent menu-bar show` to bring it back. ([#733](https://github.com/jameswyse/fleetfrog/pull/733))
- Let clients with settings access change your saved views in Fleet, Projects, Sessions, Library, Local work and Usage. ([#705](https://github.com/jameswyse/fleetfrog/pull/705))
- See GitHub Actions runner minutes and costs by repo, runner and day in Usage, the CLI and MCP. Admins need GitHub billing access. If GitHub can't confirm access, opening an Actions link shows an error. ([#779](https://github.com/jameswyse/fleetfrog/pull/779))
- Hide repos from your Local work and Grid views without moving files or changing anyone else's view. Use the Hidden filter to bring them back. ([#724](https://github.com/jameswyse/fleetfrog/pull/724))
- Alert admins about nearly full disks, offline servers, expiring keys, failed backups and integrations that stop working, even with no dashboard open. Read the alerts with `fleetfrog alerts` or the `alerts-list` tool. ([#732](https://github.com/jameswyse/fleetfrog/pull/732))
- Admins can set a Library storage allowance for each person in Users or approve a change requested by an agent. Check your use and allowance in Library settings. ([#723](https://github.com/jameswyse/fleetfrog/pull/723))
- Get a notification on your Mac when a plan limit resets, on time or early. Turn on **Limit reset notifications** in the menu bar's settings. Notifications skip limits shorter than a day. ([#748](https://github.com/jameswyse/fleetfrog/pull/748))
- Admins can see their alerts in a Mac's menu bar. The frog turns yellow until you open the menu, and choosing an alert opens it on the dashboard. ([#734](https://github.com/jameswyse/fleetfrog/pull/734))
- Merge duplicate problems from the dashboard, CLI or MCP. Both IDs keep working, and you can separate the original reports again. ([#701](https://github.com/jameswyse/fleetfrog/pull/701))
- See active and past alerts on a new Alerts page, and dismiss the ones you don't need to act on. Agents can dismiss alerts too, and `fleetfrog alerts --past` includes the ones that have ended. ([#735](https://github.com/jameswyse/fleetfrog/pull/735))
- Choose which services appear first on a project from Resources, the CLI or MCP. ([#701](https://github.com/jameswyse/fleetfrog/pull/701))
- Give problems a short title and an optional description. Search descriptions and add missing details when reporting a problem again. ([#763](https://github.com/jameswyse/fleetfrog/pull/763))
- Add short updates to problems in the dashboard, CLI and MCP. Writers can edit and delete their own updates. Merging problems keeps both sets of updates in order. ([#773](https://github.com/jameswyse/fleetfrog/pull/773))
- Browse, fix and merge problems across projects in Projects › Problems. Search and filter problems by status and sort them by reports or recency in the dashboard, CLI and MCP. ([#750](https://github.com/jameswyse/fleetfrog/pull/750))
- See when each plan limit reset, whether it came early and how much was left, under **Recent resets** on the Limits page. Agents get the same record from `limits-show`, and so does `fleetfrog limits show`. ([#740](https://github.com/jameswyse/fleetfrog/pull/740))
- Show copies under the current name in the Repos grid when GitHub confirms a rename by the same owner. Each copy keeps its own remote. ([#724](https://github.com/jameswyse/fleetfrog/pull/724))
- Show failed and interrupted replies and link forks to their original sessions when the tool records them. This now works with Claude, Codex, DeepSeek Harness, Kimi Code, OpenCode, Antigravity and ZCode. DeepSeek Harness records the source of side conversations and some older forks. ([#700](https://github.com/jameswyse/fleetfrog/pull/700))
- Find sessions in the dashboard, CLI and MCP even if you remember the words in a different order. When the exact phrase finds nothing, FleetFrog looks for all the words in one entry. ([#688](https://github.com/jameswyse/fleetfrog/pull/688))
- Archive a repo on a shared drive and restore it on another machine from Repos, the CLI or MCP. Review generated folders before saving. FleetFrog checks the copy and Git bundle before moving the original to Trash on its own disk. ([#784](https://github.com/jameswyse/fleetfrog/pull/784))
- Administrators can turn OpenTelemetry tracing on and off in Settings, check where the hub sends traces and open the trace viewer. Set the receiver on the hub before switching tracing on. ([#828](https://github.com/jameswyse/fleetfrog/pull/828))
- Turn an alert off for one disk, machine or integration, or everywhere, from its menu on the Alerts page or in **Settings › Alerts**. Agents can turn alerts off and on too. ([#736](https://github.com/jameswyse/fleetfrog/pull/736))

### Patch Changes

- Read GitHub Actions results for each pull request's current commit so older runs in the repo don't make the results look incomplete. ([#833](https://github.com/jameswyse/fleetfrog/pull/833))
- See each machine's agent version and permissions in Settings. Signed-in admins can change permissions across machines and review requests from CLI and MCP clients. Allow management on the machine before changing permissions. ([#822](https://github.com/jameswyse/fleetfrog/pull/822))
- Moving a repo copy to the Trash with its caches needs no approval. Deleting those caches at the same time needs your approval. Update the machine's agent first so it can check the cache folders and their sizes before deleting them. ([#793](https://github.com/jameswyse/fleetfrog/pull/793))
- Process batches of session updates faster when checking which tool calls saved project records and Library items. ([#830](https://github.com/jameswyse/fleetfrog/pull/830))
- Show requests, background jobs, database statements and connection waits in local hub traces. ([#817](https://github.com/jameswyse/fleetfrog/pull/817))
- Chart GPU use for the last hour, day or week and include it in machine history and prompt timelines when the agent reports it. ([#759](https://github.com/jameswyse/fleetfrog/pull/759))
- Let MCP clients sign in with a public HTTPS client ID metadata document. ([#715](https://github.com/jameswyse/fleetfrog/pull/715))
  If your hub can't reach the publisher directly over HTTPS, use a token from Settings for new Claude or Codex connections.
- Check waiting repo reports before sending a CLI or MCP action to a machine. If another repo has replaced the one you reviewed, FleetFrog skips the action. ([#702](https://github.com/jameswyse/fleetfrog/pull/702))
- Keep the last Insights figures on screen while each section refreshes, including after a hub update when the figures are still compatible. Give longer reports more time to finish. ([#686](https://github.com/jameswyse/fleetfrog/pull/686))
- Shorten the wait for database updates by saving the copy for undo in the background when PostgreSQL can clone the database. ([#712](https://github.com/jameswyse/fleetfrog/pull/712))
- Show which Docker items were deleted, which were left and which still need checking after a clean-up request. Let admins know if Docker refuses a deletion after they leave the page. ([#803](https://github.com/jameswyse/fleetfrog/pull/803))
- Keep container action results visible when a project leaves the filtered list. Tell admins when FleetFrog couldn't confirm what changed. ([#787](https://github.com/jameswyse/fleetfrog/pull/787))
- Nest sessions started through T3 Code on another machine under the session that started them. ([#754](https://github.com/jameswyse/fleetfrog/pull/754))
- Speed up session updates when one T3 Code thread starts many sessions. ([#825](https://github.com/jameswyse/fleetfrog/pull/825))
- Group session collection settings by machine and let admins switch all supported agents on or all agents off together. ([#698](https://github.com/jameswyse/fleetfrog/pull/698))
- Show the share of prompt tokens read from cache in Usage, CSV exports, the CLI and MCP. ([#815](https://github.com/jameswyse/fleetfrog/pull/815))
- Prepare recently opened Insights reports after the hub starts and after midnight in each time zone. ([#701](https://github.com/jameswyse/fleetfrog/pull/701))
- Choose whether to send coding sessions to the hub before pairing a new machine. Pairing an existing machine again keeps its choice. ([#722](https://github.com/jameswyse/fleetfrog/pull/722))
- Warn about a disk at 90% full only when it has under 100 GB free, or at 97% full whatever its size. ([#732](https://github.com/jameswyse/fleetfrog/pull/732))
- Renew access automatically for new MCP and CLI sign-ins. Existing sign-ins and tokens created in Settings keep working. ([#701](https://github.com/jameswyse/fleetfrog/pull/701))
- Speed up session uploads when the hub checks messages copied across sessions. ([#813](https://github.com/jameswyse/fleetfrog/pull/813))
- Show GitHub Actions results for private pull requests when GitHub withholds checks. Explain which token needs read access to Actions. ([#827](https://github.com/jameswyse/fleetfrog/pull/827))
- Keep Library and project lists fast as new session receipts arrive. ([#814](https://github.com/jameswyse/fleetfrog/pull/814))
- Show who last reported a problem when the linked session belongs to an earlier report. Use the current machine name in Library rows and item details after a rename. When the CLI renews access on a paired machine, fill in missing machine names on earlier saves, archives and project records from that sign-in. ([#829](https://github.com/jameswyse/fleetfrog/pull/829))
- Show Fly.io's monthly cost estimates for Sprites when available. ([#710](https://github.com/jameswyse/fleetfrog/pull/710))
- List cloud sandboxes from the CLI and MCP with an admin's settings access, even when Fleet is closed. Keep Boat costs in the right billing month when a sandbox stops around midnight. ([#714](https://github.com/jameswyse/fleetfrog/pull/714))
- Show who created each Boat sandbox and let you search by their name or email. ([#710](https://github.com/jameswyse/fleetfrog/pull/710))
- From the CLI or MCP, measure repo copies, create a missing configured folder, stash tracked changes when switching branches and look through older alerts. ([#778](https://github.com/jameswyse/fleetfrog/pull/778))

  Clients with repo and machine access can filter Git and machine activity. An admin's clients with those permissions plus settings and session access across all projects can read the full audit log. This includes clients you've already connected.

- Let a machine opt in to dashboard permission changes when pairing, from the Mac menu bar or with `fleetfrog agent allow management`. Management starts off. ([#821](https://github.com/jameswyse/fleetfrog/pull/821))
- Show total CPU cores, memory and disk space on Fleet and in the CLI and MCP. Exclude individual machines in Settings. ([#768](https://github.com/jameswyse/fleetfrog/pull/768))
- Show the account number from the Mac menu in limit reset notifications when a provider has several accounts. ([#765](https://github.com/jameswyse/fleetfrog/pull/765))
- Name destructive actions on red approval buttons and remove the repeated password row when adding a user. Keep failed account deletion messages accurate after a successful retry. ([#692](https://github.com/jameswyse/fleetfrog/pull/692))
- Show the cost of Gemini Carbon, Neon and Hydrogen in Antigravity sessions. ([#731](https://github.com/jameswyse/fleetfrog/pull/731))
- Explain how to update project links after a GitHub repo changes owners. ([#775](https://github.com/jameswyse/fleetfrog/pull/775))
- From this version on, agents keep the working version if an update crashes or the computer restarts before the new agent has stayed connected for two minutes. Fleet shows why and waits for you to retry. ([#694](https://github.com/jameswyse/fleetfrog/pull/694))
- Sort pull requests by the latest update, see who reviewed them and show comment counts. Keep the merge state when GitHub withholds checks. ([#812](https://github.com/jameswyse/fleetfrog/pull/812))
- See which pull requests need a review or are ready to merge, compare changes and open the latest session in a checkout. Choose columns, row height and grouping by repo in Pull requests. ([#764](https://github.com/jameswyse/fleetfrog/pull/764))
- Enter your GitHub username to find your pull requests and review requests without creating a personal token. ([#758](https://github.com/jameswyse/fleetfrog/pull/758))
- Use less of GitHub's shared request allowance when checking pull requests. Show when the hub will try again if GitHub refuses a request or readings get old while the allowance is low. ([#760](https://github.com/jameswyse/fleetfrog/pull/760))
- Show failed Antigravity commands in Sessions and Insights when the log records a non-zero exit code. ([#766](https://github.com/jameswyse/fleetfrog/pull/766))
- Show Docker storage totals and review stopped containers and unused resources across machines in one clean-up window. Stopped containers, volumes and images without a confirmed registry source start unselected. ([#816](https://github.com/jameswyse/fleetfrog/pull/816))
- Review ignored files before deleting worktrees in Repos → Clean up. If any change after review, FleetFrog keeps that worktree and continues with the others. You can close the review while removals finish. ([#695](https://github.com/jameswyse/fleetfrog/pull/695))
- Correct the CLI help, MCP guide, tool descriptions and website instructions for Git, sessions and client permissions. ([#706](https://github.com/jameswyse/fleetfrog/pull/706))
- Show the app and machine an agent reported when FleetFrog can't link a Library save, archive, decision, result or problem to a session. The Library machine filter includes these saves. ([#824](https://github.com/jameswyse/fleetfrog/pull/824))
- When a text search finds no sessions, the CLI in a terminal and MCP suggest trying two more short phrases with different wording. If you used filters, the CLI also suggests removing them. ([#770](https://github.com/jameswyse/fleetfrog/pull/770))
- Show which GitHub repos changed owners on Pull requests and how to update their remotes. ([#771](https://github.com/jameswyse/fleetfrog/pull/771))
- Speed up updates to a session's current T3 Code thread on hubs with long histories. ([#826](https://github.com/jameswyse/fleetfrog/pull/826))
- Flag cache size changes when you open a request to delete caches. ([#796](https://github.com/jameswyse/fleetfrog/pull/796))
- Save and turn on OpenID Connect after an admin signs in through the provider. ([#687](https://github.com/jameswyse/fleetfrog/pull/687))
- Link work on a fork in Usage to its open pull request in the upstream repository. ([#703](https://github.com/jameswyse/fleetfrog/pull/703))
- Keep machine status updates moving while session uploads wait for history. ([#810](https://github.com/jameswyse/fleetfrog/pull/810))
- Give each machine up to an hour to finish a Clean up scan. ([#707](https://github.com/jameswyse/fleetfrog/pull/707))
- Warn when a parent folder still shares files after access changes. Check client permissions at approval and defer automatic updates until transfers finish. If the connection drops when you send files, you can still track or cancel the transfer once you reconnect. If it never started, FleetFrog shows the review again. ([#789](https://github.com/jameswyse/fleetfrog/pull/789))
- Keep OpenID Connect sign-ins working through hub restarts and return signed-in browsers to their page if the provider callback loads again. ([#713](https://github.com/jameswyse/fleetfrog/pull/713))
- Load the Library and open saved items faster on hubs with many sessions. ([#809](https://github.com/jameswyse/fleetfrog/pull/809))

## 1.4.0

### Minor Changes

- Clone a GitHub repo onto selected machines from Repos, the CLI or MCP, even when no machine has a copy yet. ([#651](https://github.com/jameswyse/fleetfrog/pull/651))
- In Repos → Clean up, measure repo folders on selected machines, choose worktrees and main copies, then review what to remove. You can also clear build files and keep the code. ([#675](https://github.com/jameswyse/fleetfrog/pull/675))
- Keep partial Library uploads of 8 MiB or more so a retry can send just the remaining bytes. ([#672](https://github.com/jameswyse/fleetfrog/pull/672))
- See how busy the machine was during a prompt in the session timeline and with `sessions-timeline`. ([#669](https://github.com/jameswyse/fleetfrog/pull/669))
- Disk measurements now identify the checkout so the agent can detect a replacement folder and check for local work before a Clean up removal. ([#654](https://github.com/jameswyse/fleetfrog/pull/654))

### Patch Changes

- Tell agents how to free up disk space, clone a GitHub repo no machine has yet and see how busy a machine was during a prompt. ([#685](https://github.com/jameswyse/fleetfrog/pull/685))
- Show how many repos are still waiting for a GitHub reading after a restart. Only warn about repos GitHub refused to read. ([#682](https://github.com/jameswyse/fleetfrog/pull/682))
- Group full copies of Codex conversations even when Codex changes the timestamps. Show forks separately as soon as their messages differ. ([#625](https://github.com/jameswyse/fleetfrog/pull/625))
- Load tool counts and refusal rates in Insights without timing out on large histories with many copied calls. ([#680](https://github.com/jameswyse/fleetfrog/pull/680))
- Show interrupted and failed Pi replies and link forks to their original sessions. ([#625](https://github.com/jameswyse/fleetfrog/pull/625))
- Keep long approval links while signing in with a provider, even when many other people are signing in. ([#668](https://github.com/jameswyse/fleetfrog/pull/668))
- Fast-forward parked branches from Repos, the CLI, or MCP. ([#627](https://github.com/jameswyse/fleetfrog/pull/627))
- Keep changes to different settings in the same view when two tabs save at once. ([#666](https://github.com/jameswyse/fleetfrog/pull/666))
- Tell agents whether scripts are on and what works in a saved web page. ([#673](https://github.com/jameswyse/fleetfrog/pull/673))
- Retry brief GitHub outages silently and keep the time of the last successful pull request check. ([#679](https://github.com/jameswyse/fleetfrog/pull/679))
- Count Codex responses once across copied turns and recover missing models from matching response IDs. ([#637](https://github.com/jameswyse/fleetfrog/pull/637))
- Remember a saved web page's ticks and other localStorage values across versions and devices. ([#674](https://github.com/jameswyse/fleetfrog/pull/674))
- Link sessions in Claude Code scratchpads to the session that started them and use its project when no closer match exists. ([#625](https://github.com/jameswyse/fleetfrog/pull/625))
- Keep copied Codex sessions grouped correctly when you link a folder or delete a project. Sessions without dates no longer stop the hub from finding copies. When Codex changes the timestamps in a copy, subagent usage stays with the prompt that started it. ([#670](https://github.com/jameswyse/fleetfrog/pull/670))

## 1.3.0

### Minor Changes

- Read your Antigravity command-line sessions and see their token counts and costs in Usage. ([#443](https://github.com/jameswyse/fleetfrog/pull/443))
- FleetFrog can update agents by itself after you update the hub. Turn on **Update agents** in **Settings › Automation**. It updates one machine at a time, tries again when an update fails, and stops and tells you when an agent doesn't come back. ([#402](https://github.com/jameswyse/fleetfrog/pull/402))
- Searching the Library now puts the best matches first and shows the line that matched, for people and agents. Your words can be anywhere in an item, and the code inside a web page no longer counts as a match. ([#412](https://github.com/jameswyse/fleetfrog/pull/412))
- Usage shows what each branch cost, with a link to its pull request. `usage-show` groups by branch too. ([#470](https://github.com/jameswyse/fleetfrog/pull/470))
- A hub or agent built from source shows the commit it was built from beside its version, such as `1.2.0 (62ffe9baa)`. The `machines-list` tool and `fleetfrog machines` give the commit too. A released version looks the same as before. ([#501](https://github.com/jameswyse/fleetfrog/pull/501))
- Set a price for a model FleetFrog doesn't recognise in **Settings › Prices**. Usage lists models without a price and the tokens left out of the cost. ([#430](https://github.com/jameswyse/fleetfrog/pull/430))
- Let individual MCP clients and CLI tokens change settings such as model and GitHub Actions runner prices, scanning intervals and machine groups when you allow it. ([#557](https://github.com/jameswyse/fleetfrog/pull/557))
- Copy any note an agent wrote between its tool calls, with its Markdown. A prompt that another agent or T3 Code sent now names it, and links to the session it came from. ([#408](https://github.com/jameswyse/fleetfrog/pull/408))
- Usage shows what each repository cost, including work outside a project. Choose **Repository** above the chart, or pick one in the **Filter** menu. Agents can ask for the same with `usage-show`. ([#389](https://github.com/jameswyse/fleetfrog/pull/389))
- `FLEETFROG_TRUSTED_PROXIES` names the proxies that can tell the hub where a visitor comes from, and `FLEETFROG_ALLOWED_HOSTS` limits the names the dashboard answers to. A hub without them works as before, and its log suggests them when they would help. ([#664](https://github.com/jameswyse/fleetfrog/pull/664))
- A session shows what an agent's edit changed as one diff, with the added and removed lines marked, whichever agent made it. A long tool call, such as writing a large file, now shows its fields instead of raw JSON. ([#380](https://github.com/jameswyse/fleetfrog/pull/380))
- Follow examples from `insights-show` to the relevant step in a session. The time windows in `limits-show` match the labels on the Limits page. ([#453](https://github.com/jameswyse/fleetfrog/pull/453))
- See your exe.dev VMs on Fleet, beside your Boat sandboxes in **Cloud sandboxes**. An admin connects exe.dev in **Settings › exe.dev** with a token that can only list VMs and read how busy they are. If one provider stops answering, the other's sandboxes stay, and the group says which one to check. ([#373](https://github.com/jameswyse/fleetfrog/pull/373))
- Agents give a link that always opens the newest version of a Library item, unless they were asked about an exact version. ([#435](https://github.com/jameswyse/fleetfrog/pull/435))
- Find the sessions that edited a file, from the Sessions filter, a session's list of edited files or `sessions-list`. A session also links to the others in its folder. ([#451](https://github.com/jameswyse/fleetfrog/pull/451))
- Edits in a session show line numbers where they are known: for edits by Claude Code to one place in a file, and for the new files in a patch. Each agent reads its session logs again after it updates, to find the lines of earlier edits. ([#506](https://github.com/jameswyse/fleetfrog/pull/506))
- Library items can go in folders inside their project, and the ones you open most can be pinned to the top. Agents see a project's folders and pins, and can move, rename and pin items with `library-edit`. ([#441](https://github.com/jameswyse/fleetfrog/pull/441))
- When the hub restarts, the dashboard reconnects and takes you back to the same page. If you have an open form or unsaved text, it waits until you leave the page to load the new version. ([#524](https://github.com/jameswyse/fleetfrog/pull/524))
- An admin's agent can ask to delete a copy for good, delete items in the Trash, or remove a worktree that holds changes, ignored files or a lock. You review and approve each request on a page that names what you'd lose. ([#584](https://github.com/jameswyse/fleetfrog/pull/584))
- An admin's agent can ask to start emptying the Trash automatically, to empty it sooner, or to remove a machine from FleetFrog. You approve each request on a page that lists the copies that would go first, or what FleetFrog would forget. ([#585](https://github.com/jameswyse/fleetfrog/pull/585))
- `insights-failures` counts why tool calls failed, such as a missing command, a refused permission or a failed test, with an example of each. `insights-show` can group by `reason`. ([#418](https://github.com/jameswyse/fleetfrog/pull/418))
- Check that backups can be read back. About once a week, the hub downloads the backup it just made and reads all of it, and **Settings › Backups** shows when it last did. ([#449](https://github.com/jameswyse/fleetfrog/pull/449))
- See what came out of a session. **Saved** lists the Library versions, decisions, results and problems an agent saved in it, and links each one to the step that saved it. ([#400](https://github.com/jameswyse/fleetfrog/pull/400))
- Encrypt backups before they leave the hub. Turn it on in **Settings › Backups**, and save the key it shows you somewhere else, because nobody can open the backups without it. ([#440](https://github.com/jameswyse/fleetfrog/pull/440))
- Let an admin's MCP clients and CLI set a machine's Archive folder and turn its repos on or off. This needs **Allow changing settings**. ([#581](https://github.com/jameswyse/fleetfrog/pull/581))
- Measure Claude Code skill loads and added copies in Insights, including earlier sessions whose logs are still available. ([#551](https://github.com/jameswyse/fleetfrog/pull/551))
- Let an admin's MCP clients and CLI archive and unarchive copies, move an inspected copy to the Trash, restore from it and forget unavailable copies. This needs **Allow repo and machine actions**. ([#581](https://github.com/jameswyse/fleetfrog/pull/581))
- Let an admin's MCP clients and CLI move branches and stashes to the Trash, and remove an inspected worktree with no uncommitted changes or ignored files other than caches. This needs **Allow repo and machine actions**. ([#583](https://github.com/jameswyse/fleetfrog/pull/583))
- See Antigravity plan limits on **Limits** and with `limits-show`. Update FleetFrog on machines that have both T3 Code and `agy`. ([#512](https://github.com/jameswyse/fleetfrog/pull/512))
- Link your Tailscale login to your account from **Settings › Profile**, including when a sign-in provider created that account. Admins can unlink someone's Tailscale login in **Settings › Users**, so the person can link a different one. ([#482](https://github.com/jameswyse/fleetfrog/pull/482))
- Let an admin's MCP clients and CLI inspect a repo before a cleanup, measure disk use, update agents and change the folders FleetFrog looks in for repos. This needs **Allow repo and machine actions**. ([#580](https://github.com/jameswyse/fleetfrog/pull/580))
- A machine's new Disk tab shows what fills its disk, from working copies and their build output to agent sessions, containers and package caches. It also lists the largest working copies and those unchanged for a month. ([#410](https://github.com/jameswyse/fleetfrog/pull/410))
- Let authorised clients pull and clone repos, switch branches without discarding changes and stash changes. Recheck the checkout on the machine before changing working files. ([#571](https://github.com/jameswyse/fleetfrog/pull/571))
- Group MCP tools by task. Refresh your client's tools and update saved instructions to use names such as `projects-find`, `sessions-list` and `library-show`. Use `library-display` to show an item in chat and `repos-list` to include clean working copies. ([#562](https://github.com/jameswyse/fleetfrog/pull/562))
- Ask an agent whether a plan is likely to run out before it resets.
- Ask an agent connected to FleetFrog, or `fleetfrog machines show <id>`, which coding agents a computer has installed and their versions. Update the hub first, then the FleetFrog agent on that computer. ([#521](https://github.com/jameswyse/fleetfrog/pull/521))
- Connect your Tailscale network in **Settings › Tailscale**, and FleetFrog warns admins 14 days before a machine's key expires and it drops off the network. A machine's page shows its Tailscale address, name and version, and whether an update is available. The settings page also lists the Linux and macOS devices that aren't in FleetFrog, to add or ignore. FleetFrog only reads the network, and finds a machine once its agent is updated. ([#394](https://github.com/jameswyse/fleetfrog/pull/394))
- Find and read your Kimi Code sessions, and count them in Usage, as with your other agents. ([#403](https://github.com/jameswyse/fleetfrog/pull/403))
- Rename a Library folder without breaking links or pins from the dashboard, CLI or MCP. You need edit access to every item. Only the owner can rename a folder that includes items in the trash. ([#636](https://github.com/jameswyse/fleetfrog/pull/636))
- A decision recorded about a Library item now shows on that item, and agents read it with the item. ([#370](https://github.com/jameswyse/fleetfrog/pull/370))
- Let clients fetch repos, rescan machines, check readings and activity, and cancel runs with separate permission. ([#563](https://github.com/jameswyse/fleetfrog/pull/563))
- Archive a Library item that's been replaced or turned out to be wrong, so people and agents stop finding it. Say what replaces it, and the old item links to the new one. To see archived items, choose **Archived** in the **Filter** menu. Agents can archive and restore items too. ([#370](https://github.com/jameswyse/fleetfrog/pull/370))
- Open Insights to see where agents spend time, find slow or failing tools and compare models. Follow a number to an example in its session. ([#537](https://github.com/jameswyse/fleetfrog/pull/537))
- Use `fleetfrog` for the command line and the machine agent. Sign in with `fleetfrog login`, then try `fleetfrog projects`, `fleetfrog repos local` or `fleetfrog library search`. Scripts can set `FLEETFROG_HUB_URL` and `FLEETFROG_TOKEN`. Move machine commands under `fleetfrog agent` and local MCP clients to `fleetfrog mcp`. Run `fleetfrog agent install` after updating an existing service. ([#573](https://github.com/jameswyse/fleetfrog/pull/573))
- Add FleetFrog to your phone's home screen. It has its own icon and opens full screen, and if it can't reach your hub when you open it, it says so and opens by itself once it can. This needs HTTPS. ([#381](https://github.com/jameswyse/fleetfrog/pull/381))
- An agent can ask you to delete a project, record, session or one version of a Library item for good. Review what you'd lose and approve or decline the request in the dashboard. ([#588](https://github.com/jameswyse/fleetfrog/pull/588))
- The Library groups items by project, and splits each project by folder or date. It remembers the projects you leave open, and folds away the ones with nothing new. The **View** menu changes the grouping, and can show a panel of projects and folders beside the list. ([#446](https://github.com/jameswyse/fleetfrog/pull/446))
- Choose how often the hub backs up to a bucket, and how many daily, weekly, monthly and yearly backups it keeps. Hubs that already back up carry on as before until you change this in **Settings › Backups**. After a restore, a hub no longer deletes the backups that were already in the bucket. ([#395](https://github.com/jameswyse/fleetfrog/pull/395))
- Link your sign-in provider to the account you already have, from **Settings › Profile**, even when the provider has a different email address for you or doesn't confirm it. FleetFrog asks for your password first, or checks your Tailscale login if you don't have one. ([#480](https://github.com/jameswyse/fleetfrog/pull/480))
- `fleetfrog problems` and `problems-list` show the open problems in every project from any folder, and `fleetfrog projects` and `projects-list` list just your projects. ([#582](https://github.com/jameswyse/fleetfrog/pull/582))
- Press `Ctrl K`, or `⌘K` on a Mac, to search machines, projects, repos, sessions, Library items, settings and problems by name and go straight to one. The search button in the header does the same. ([#426](https://github.com/jameswyse/fleetfrog/pull/426))
- FleetFrog can empty the repos trash by itself. In **Settings › Automation**, choose to permanently delete checkouts 7, 30 or 90 days after they went to the trash. **Trash** shows when each one will be deleted. Checkouts that are in the trash when you upgrade count from the upgrade. ([#427](https://github.com/jameswyse/fleetfrog/pull/427))
- Record a decision from a prompt or reply in a session. The decision links back to that message for anyone who can open the session. ([#438](https://github.com/jameswyse/fleetfrog/pull/438))
- Find open pull requests, direct review requests and local branches in Repos or with `repos-list`. In the grid, choose **View** then **Sessions** to compare the latest session on each machine. ([#559](https://github.com/jameswyse/fleetfrog/pull/559))
- Searching sessions also finds a session by its title. ([#407](https://github.com/jameswyse/fleetfrog/pull/407))
- Agents can find which Library item and version a file is. `library-search` takes the file's SHA-256 checksum, and `fleetfrog library search` takes its path with `--file`. ([#476](https://github.com/jameswyse/fleetfrog/pull/476))
- Count a slash command someone typed, such as `/review the import`, as a prompt. Sessions that started with one now have a title. ([#454](https://github.com/jameswyse/fleetfrog/pull/454))
- `sessions-timeline` takes `prompt` to show one prompt's steps, and how long the model, tools, subagents and waiting for you each took. `usage-show` shows how much of a session's cost was its subagents. ([#432](https://github.com/jameswyse/fleetfrog/pull/432))
- See your Fly.io Sprites on Fleet, in **Cloud sandboxes** beside Boat and exe.dev, with which ones are running and which are asleep. An admin connects Fly.io in **Settings › Fly.io** with a token that can only read Sprites. Reading never wakes one. ([#391](https://github.com/jameswyse/fleetfrog/pull/391))
- Sessions from T3 Code take their thread's title and have an **Open in T3 Code** button. A machine's page shows its T3 Code version. ([#371](https://github.com/jameswyse/fleetfrog/pull/371))
- FleetFrog warns admins 14 days before a GitHub token expires, and **Settings › GitHub** shows each token's expiry date. The audit log now says when someone replaced a token or key for GitHub, Tailscale, Boat, exe.dev or Fly.io, instead of recording another connection. ([#475](https://github.com/jameswyse/fleetfrog/pull/475))
- An agent that saves a new Library item is told about items with a similar title in the same project, so it can archive one its work replaces. ([#370](https://github.com/jameswyse/fleetfrog/pull/370))
- Group Usage by token type or speed to see what makes up the estimated cost and how much extra fast responses cost. ([#616](https://github.com/jameswyse/fleetfrog/pull/616))
- A connected client can ask to discard changes in a repo or permanently delete a Library item. It gives you a link to a page that shows exactly what would go, and nothing happens until you approve it. ([#578](https://github.com/jameswyse/fleetfrog/pull/578))
- Sessions show the title that Codex, Claude Code, DeepSeek Harness or Pi gave them, or that you gave them there, instead of the opening request. Codex sessions you already have get their titles straight away. Others get theirs after you next use them. ([#511](https://github.com/jameswyse/fleetfrog/pull/511))
- Download every file of a Library item as one zip, with **Download all** beside its files. ([#481](https://github.com/jameswyse/fleetfrog/pull/481))
- Search and read your ZCode sessions and see their token use and estimated cost in Usage. ([#459](https://github.com/jameswyse/fleetfrog/pull/459))

### Patch Changes

- The CLI and MCP name unpushed branches and point you to the machine where FleetFrog last saw unfinished work. If two machines have the same name, use the ID in the hint. ([#616](https://github.com/jameswyse/fleetfrog/pull/616))
- Find open pull requests beyond GitHub's first page. If the hub isn't connected to GitHub, FleetFrog also shows pull requests the GitHub CLI found on your machines, even when there's no local branch. ([#620](https://github.com/jameswyse/fleetfrog/pull/620))
- Open a session's Timeline faster, even when many subagents handled one prompt each. ([#458](https://github.com/jameswyse/fleetfrog/pull/458))
- Repos can load large fleets over slow connections without repeatedly restarting the download. ([#455](https://github.com/jameswyse/fleetfrog/pull/455))
- See how long each Pi tool call took, even when several results arrived together. ([#616](https://github.com/jameswyse/fleetfrog/pull/616))
- Filtering pull requests by machine keeps the latest details FleetFrog has, even when an older agent reports the same branch. Repos explains when GitHub review details are unavailable. ([#639](https://github.com/jameswyse/fleetfrog/pull/639))
- Find edits, commits to push, branches without an upstream and stashes across machines in Repos. ([#556](https://github.com/jameswyse/fleetfrog/pull/556))
- Choose **Try again** in Safari to reload a chat item if the viewer didn't finish downloading. ([#636](https://github.com/jameswyse/fleetfrog/pull/636))
- Filter turn and compaction reports by project or date in Insights. ([#541](https://github.com/jameswyse/fleetfrog/pull/541))
- Compare plan limits across accounts. Open an account to see its folders, exact reset times and when FleetFrog last checked it. ([#536](https://github.com/jameswyse/fleetfrog/pull/536))
- Shorten account setup and Settings instructions and clarify how to retry a failed sign-in. ([#545](https://github.com/jameswyse/fleetfrog/pull/545))
- Search a project's sessions for the last successful command for a task. Open the matching step to see its input and output. ([#636](https://github.com/jameswyse/fleetfrog/pull/636))
- FleetFrog tracks up to 100 disks per machine. ([#414](https://github.com/jameswyse/fleetfrog/pull/414))
- See how much disk space belongs to a working copy alone, including its dependencies and build output. On a Mac, the estimate may take longer to appear after a write. ([#616](https://github.com/jameswyse/fleetfrog/pull/616))
- Show when each connected client was last used in Settings › Clients. ([#473](https://github.com/jameswyse/fleetfrog/pull/473))
- Fleet, Library, Sessions and Usage open and reconnect faster on large fleets. They download repository counts without the details of every working copy. ([#442](https://github.com/jameswyse/fleetfrog/pull/442))
- In Local work, see recent edits and stashes first. Linked worktrees show the same stashes. Update the agent to get the new order. ([#658](https://github.com/jameswyse/fleetfrog/pull/658))
- Before discarding changes, FleetFrog rechecks the repo, branch, commit and, when available, the full list of changed files. When switching branches, preview files that would be replaced and see which changes Git kept. ([#616](https://github.com/jameswyse/fleetfrog/pull/616))
- Find sessions from one checkout by machine, folder and repo in the dashboard, CLI and MCP. ([#616](https://github.com/jameswyse/fleetfrog/pull/616))
- Keep the hub answering while it reads unusually long sessions, titles and reports. ([#422](https://github.com/jameswyse/fleetfrog/pull/422))
- Open Timeline faster for sessions that started many subagents. ([#616](https://github.com/jameswyse/fleetfrog/pull/616))
- Keep loading pages with more than six dashboard windows visible at once over plain HTTP. Project updates now arrive over the WebSocket that each page already has open. ([#377](https://github.com/jameswyse/fleetfrog/pull/377))
- Run `fleetfrog ssh <machine>` to connect using your OpenSSH settings. FleetFrog uses the machine's configured SSH name or falls back to its hostname. See both with `fleetfrog machines show <name>`. ([#616](https://github.com/jameswyse/fleetfrog/pull/616))
- Use **Repos › Clean up** to compare folder sizes, files you can rebuild and Git status across machines. ([#628](https://github.com/jameswyse/fleetfrog/pull/628))
- Open tool reports, count calls and search for failures faster in large session histories. ([#616](https://github.com/jameswyse/fleetfrog/pull/616))
- Trim Fleet and Repos instructions and explain what to do when a machine stops responding. ([#546](https://github.com/jameswyse/fleetfrog/pull/546))
- After a sign-in through your provider fails, signing in opens the page you first asked for. ([#533](https://github.com/jameswyse/fleetfrog/pull/533))
- Create, edit and preview groups in **View › Groups** in Fleet, Projects and Repos. Review your changes together before saving them. ([#616](https://github.com/jameswyse/fleetfrog/pull/616))
- After the OpenID Connect provider's settings change, an admin has to sign in through it once before they can turn off their other sign-in methods, so nobody locks themselves out. ([#417](https://github.com/jameswyse/fleetfrog/pull/417))
- Keep edits to different OpenID Connect settings and repository folders when admins save at the same time. Save a project's name, icon and group in one request. ([#463](https://github.com/jameswyse/fleetfrog/pull/463))
- The owner's audit log records items FleetFrog automatically deletes from the Library trash. ([#646](https://github.com/jameswyse/fleetfrog/pull/646))
- Start editing a Library file near the passage you were reading and search your draft with **Find**. FleetFrog lets you know if another file in the item changes while you edit. ([#636](https://github.com/jameswyse/fleetfrog/pull/636))
- When you switch sign-in providers, **Profile** shows who needs to link their account again. Admins can edit those people's names in **Users**. If you switched before upgrading, save the provider settings again or wait until someone signs in with the new provider. ([#525](https://github.com/jameswyse/fleetfrog/pull/525))
- See which skills agents load, how much text they add and when agents read them again in Insights. ([#543](https://github.com/jameswyse/fleetfrog/pull/543))
- Count tool calls faster when asking about activity across many sessions. ([#421](https://github.com/jameswyse/fleetfrog/pull/421))
- Stop an edit to a machine from being skipped when someone else changes it at the same moment, and record the right old name in the audit log. ([#466](https://github.com/jameswyse/fleetfrog/pull/466))
- Fleet groups Boat CI runners in one expandable row and shows Fly.io Sprite limits. Compact rows show CPU and memory capacity when usage is unavailable. Fleet now says when a connected provider returns no machines. ([#504](https://github.com/jameswyse/fleetfrog/pull/504))
- Show a T3 Code thread that changed provider as one row in Sessions, and place more of the sessions that Codex starts beneath the one that started them. ([#518](https://github.com/jameswyse/fleetfrog/pull/518))
- Match T3 Code tasks sent without an instructions block to their starting sessions and keep T3 notes out of generated titles. ([#568](https://github.com/jameswyse/fleetfrog/pull/568))
- Compare agent activity with the previous period in Insights, then open a report on turns and models, tools or skills. ([#549](https://github.com/jameswyse/fleetfrog/pull/549))
- Expand nested sessions in Timeline to see when each agent worked on the same time scale.
- Preview where a repo will move when its folder is a symbolic link. Git repair instructions include the worktree path when known. FleetFrog checks for commits and paused Git operations before removing a worktree. ([#616](https://github.com/jameswyse/fleetfrog/pull/616))
- Reduce the space each session takes in the database and its backups. ([#387](https://github.com/jameswyse/fleetfrog/pull/387))
- See how many coding agent processes are running under the same user account as FleetFrog on each machine, including Grok Build on Linux. The count includes idle processes and doesn't trigger alerts. ([#636](https://github.com/jameswyse/fleetfrog/pull/636))
- **Settings › Audit log**, running actions and the results beside a copy now show the actions only admins can start, such as discarding work or moving a copy to the trash, to admins only. ([#508](https://github.com/jameswyse/fleetfrog/pull/508))
- FleetFrog measures disk use daily when the machine is plugged in and idle. The dashboard tells you when the agent needs an update to measure disk use. ([#616](https://github.com/jameswyse/fleetfrog/pull/616))
- You can leave your name out when you get back into your account with a set-up code. If no account has the email address you enter, the form says so and you can use the same code again. ([#528](https://github.com/jameswyse/fleetfrog/pull/528))
- Keep showing pull requests after a GitHub repo changes its name. In Settings, see which copies still use the old name and copy the command to update each one. ([#570](https://github.com/jameswyse/fleetfrog/pull/570))
- Use `fleetfrog actions list requests` to find approval links for pending requests. ([#582](https://github.com/jameswyse/fleetfrog/pull/582))
- If a `before` filter is invalid, the error identifies the filter. ([#378](https://github.com/jameswyse/fleetfrog/pull/378))
- The audit log now shows when you move a session to another project. ([#420](https://github.com/jameswyse/fleetfrog/pull/420))
- Disk measurements resume when a machine reconnects. You can cancel one while it's offline. Screen readers identify the machine for each warning in Fleet. ([#590](https://github.com/jameswyse/fleetfrog/pull/590))
- Retry a failed save without retyping scanning intervals. Select new projects in Clients without reloading the page. ([#456](https://github.com/jameswyse/fleetfrog/pull/456))
- See the tool refusal rate in Insights. For calls that timed out, Sessions and `fleetfrog insights failures` show how long the call ran when the log includes a duration. ([#628](https://github.com/jameswyse/fleetfrog/pull/628))
- Show admins this month's GitHub Actions cost in Fleet when the token can read billing. ([#555](https://github.com/jameswyse/fleetfrog/pull/555))
- Explain in the agent guide how to change machines, repos and settings. ([#576](https://github.com/jameswyse/fleetfrog/pull/576))
- Search further back in your sessions from the dashboard before a slow search stops, and wait less when your newest sessions are very long. ([#493](https://github.com/jameswyse/fleetfrog/pull/493))
- Refuse Library files that belong in a `.git` folder. ([#416](https://github.com/jameswyse/fleetfrog/pull/416))
- See the first file a patch changes and how many others it affects in the session, Timeline and `insights-failures`. ([#487](https://github.com/jameswyse/fleetfrog/pull/487))
- Keep tool outcomes and skill loads visible while sessions sync again. Log when another paired machine already collects a session. ([#592](https://github.com/jameswyse/fleetfrog/pull/592))
- Reuse a Library item's unchanged files when a new version is saved, so they aren't sent or stored again, and keep its picture until the file it shows changes. ([#435](https://github.com/jameswyse/fleetfrog/pull/435))
- Keep uncommitted and unpushed work visible with its last reading when a checkout becomes unavailable. Reconnect the drive or check the folder permissions to refresh it. You can also forget the checkout without touching its files. ([#560](https://github.com/jameswyse/fleetfrog/pull/560))
- Find text in older sessions faster when recent sessions have no matches. ([#428](https://github.com/jameswyse/fleetfrog/pull/428))
- Show running GitHub Actions jobs in Fleet and let admins edit per-minute runner prices. ([#558](https://github.com/jameswyse/fleetfrog/pull/558))
- Keep provider sign-ins working while many others are started. ([#664](https://github.com/jameswyse/fleetfrog/pull/664))
- Let only admins cancel the actions only admins can start, and clone a repository only from an address that matches it. ([#415](https://github.com/jameswyse/fleetfrog/pull/415))
- When a scan changes which copies would stop being tracked, agents must review the folder list again. A fleet update skips machines with queued or running repo actions. ([#616](https://github.com/jameswyse/fleetfrog/pull/616))
- Give agents shorter answers. `projects-show` and `projects-find` leave out linked worktrees, `machines-list` compares the figures that matter, and `library-show` lists the first 20 files. Each can still return everything.
- Link more T3 Code sessions to the session that started them, including earlier sessions. ([#544](https://github.com/jameswyse/fleetfrog/pull/544))
- Group awake CI runners and inactive cloud sandboxes in separate rows in Fleet. ([#547](https://github.com/jameswyse/fleetfrog/pull/547))
- When you upgrade, update saved MCP calls to use `project` and `machine` in place of the top-level arguments `projectId` and `machineId`. ([#378](https://github.com/jameswyse/fleetfrog/pull/378))

## 1.2.0

### Minor Changes

- Fleet shows whether a machine is online with a dot on its picture, and session lists show each session's providers beside its title and a picture of its machine. The **Status** and **Provider** columns are off to make room: turn them on in the **View** menu. ([#361](https://github.com/jameswyse/fleetfrog/pull/361))
- Find your way around long sessions: prompts are grouped by day, messages from other agents are folded, and the sessions a prompt started are listed under it. ([#343](https://github.com/jameswyse/fleetfrog/pull/343))
- Open saved web pages in the Library and in chats, with a button to read their source. Scripts are off until you enable them, and never run in chats. If your proxy has its own sign-in page, let everything under `/library-pages` through without it. ([#339](https://github.com/jameswyse/fleetfrog/pull/339))
- See pull requests from all of your GitHub organisations. **Settings › GitHub** lists each owner of your repos that the hub can't read yet, with a link that creates a token for it. If GitHub stops accepting one token, the others keep working and a notice names the owner. Your existing connection keeps working. ([#330](https://github.com/jameswyse/fleetfrog/pull/330))
- Opening the dashboard, or coming back to its tab, now reads pull requests from GitHub again when the last reading is more than a minute old, instead of waiting for the interval in Settings › Scanning. This covers the pull requests that the hub reads with a token from Settings › GitHub. When little of GitHub's hourly limit is left, the hub waits for the interval as before. ([#338](https://github.com/jameswyse/fleetfrog/pull/338))
- Project records, problems and the Library usually update within two seconds when an agent, or another of your devices, changes them. Settings › Clients updates when a client signs in or out. ([#345](https://github.com/jameswyse/fleetfrog/pull/345))
- See CPU, memory, network speed and temperature change every two seconds on Fleet and a machine's page. Figures that stop arriving are marked. Update each machine's agent to get live readings. ([#342](https://github.com/jameswyse/fleetfrog/pull/342))
- The hub checks a connected GitHub for pull requests at least every two minutes while someone is looking at the dashboard. It goes back to the interval in Settings › Scanning when GitHub's hourly limit runs low. ([#353](https://github.com/jameswyse/fleetfrog/pull/353))
- See a saved file, commit or new branch on the dashboard within about 10 seconds, and a new clone or worktree within about 30, while the dashboard is on screen. A machine with many repos checks the ones you've used in the last hour first. If the pace while the dashboard is on screen was still the old 30 seconds, it's now 10. Update each machine's agent to get the faster checks. ([#351](https://github.com/jameswyse/fleetfrog/pull/351))
- See more about your Boat sandboxes on Fleet. **Cloud sandboxes** is now a group like your machine groups, with each sandbox's CPU, memory and disk use, when it stops, and what it costs. Sandboxes that ended in the last 24 hours stay listed, with how long they ran and the most CPU and memory they used. Filter to the group, or move it among your own groups in **Manage groups**. ([#341](https://github.com/jameswyse/fleetfrog/pull/341))
- Ignore a GitHub organisation you don't want to connect in Settings › GitHub, so FleetFrog stops asking for a token for it. ([#363](https://github.com/jameswyse/fleetfrog/pull/363))
- A dashboard left in a background tab, or on a laptop you've closed, no longer makes your machines check Git more often or the hub keep reading GitHub. They speed up again when you come back to it. After you upgrade, reload any dashboard you left open, so that the hub can tell when you're looking at it. ([#333](https://github.com/jameswyse/fleetfrog/pull/333))
- The session lists, an open session, Usage and your limits update a few seconds after an agent does something, instead of every 30 seconds or every minute. ([#350](https://github.com/jameswyse/fleetfrog/pull/350))
- New accounts start with a more useful view of each page. Fleet shows network speed and temperature and hides empty groups, Projects leaves out services, the Library shows a grid, Sessions is compact with each session's duration and working time, and Usage shows every token column. Views you've changed stay as they are, and Reset view gives you the new ones. ([#369](https://github.com/jameswyse/fleetfrog/pull/369))
- See a machine's network speed and CPU temperature on its Overview, now and over the last hour, day or week. Coding agents get the latest figures too. Update each machine's agent to start collecting them. ([#332](https://github.com/jameswyse/fleetfrog/pull/332))
- Show network speed and CPU temperature on Fleet: turn on their columns in the **View** menu. ([#349](https://github.com/jameswyse/fleetfrog/pull/349))

### Patch Changes

- Read sandboxes from Boat every ten seconds while a dashboard is open, instead of every five minutes, so short-lived ones show on Fleet. ([#331](https://github.com/jameswyse/fleetfrog/pull/331))
- Stop the browser console reporting blocked styles on every page. ([#368](https://github.com/jameswyse/fleetfrog/pull/368))
- Nest a session under the one that started it straight away, even when the starter had already finished its turn. ([#337](https://github.com/jameswyse/fleetfrog/pull/337))
- Show the frog while FleetFrog is starting. ([#356](https://github.com/jameswyse/fleetfrog/pull/356))

## 1.1.0

### Minor Changes

- See which Boat.dev sandboxes are still awake in Fleet, and what they've cost this month. An admin connects Boat in **Settings › Boat** with a key that can only read sandboxes. ([#315](https://github.com/jameswyse/fleetfrog/pull/315))
- Back up to a bucket every day. Choose one on any S3-compatible storage in **Settings › Backups**, and see when the last backup finished, how big it was and why one failed. ([#304](https://github.com/jameswyse/fleetfrog/pull/304))
- Collect sessions about three times faster over a slow connection. The agent now compresses what it sends, once the hub and the agent are both updated. ([#306](https://github.com/jameswyse/fleetfrog/pull/306))
- A machine's page lists every disk and ZFS pool it has, and a pool shows its usable space instead of one dataset. Fleet adds a machine's disks together. To show the fullest disk or a particular one, change **Disk use** in the machine's settings. A disk that is nearly full is named, even when the machine has plenty of space elsewhere. In the output of `machines`, `usage.disks` replaces `usage.disk`. ([#268](https://github.com/jameswyse/fleetfrog/pull/268))
- Tell admins at the top of every page when the last backup to a bucket failed. ([#308](https://github.com/jameswyse/fleetfrog/pull/308))
- Searching sessions is much faster with a large history, usually under two seconds. When a search would take longer, it shows what it has found and how far back it looked, and **Search older sessions** carries on. For agents, `history-sessions` and `history-search` return `searchedTo` when that happens. The first start after this update can take several minutes if you have a large history, while the hub rebuilds its search index. ([#282](https://github.com/jameswyse/fleetfrog/pull/282))
- A record's or Library item's link to its session now opens at the moment an agent saved it. On a phone, the audit log names the filters in use while they're hidden, and a machine's repos show their full paths. Setting up backups shows which time zone the hour is in. Pressing Show more for the last time in a session or a long output keeps keyboard focus there. ([#312](https://github.com/jameswyse/fleetfrog/pull/312))
- See open pull requests in Repos even when no machine has the branch or every machine is asleep. An admin connects GitHub in **Settings › GitHub** with a token that can only read pull requests. ([#311](https://github.com/jameswyse/fleetfrog/pull/311))
- Agents can count how agents work with `history-activity`: which tools and commands fail, time out, are denied or are run again, how agents and models compare, and how often conversations compact. `history-failures` lists the calls that failed, with what each one ran and returned. After the upgrade, the hub prepares your existing sessions in the background, newest first. ([#310](https://github.com/jameswyse/fleetfrog/pull/310))
- Choose what FleetFrog does with each machine. Turn off **Repositories** or **Agent sessions** in a machine's settings, and the machine leaves the pages, columns and lists for that feature. Its collected sessions and saved folders stay. You can also give a machine a purpose, such as Server or Storage. When you add a machine, its purpose turns the features on or off for you. ([#272](https://github.com/jameswyse/fleetfrog/pull/272))
- Add links to a machine, such as its page in Beszel or Proxmox, its router or a runbook. Add them under **Links** in the machine's settings, and open them from the top of its page. Agents see them too. ([#305](https://github.com/jameswyse/fleetfrog/pull/305))
- You can add a problem without a workaround, and agents can report one before they've found a way past it. In Projects, **Filter** now finds projects with open problems. The filter that was called **Problems** is now **Repo problems**, because it finds repositories that need attention. Update `fleetfrog-cli` along with the hub, because the earlier version can't read a project that has a problem without a workaround. ([#279](https://github.com/jameswyse/fleetfrog/pull/279))
- Check GitHub once a day for a new version of FleetFrog. To turn this off, set `FLEETFROG_CHECK_FOR_RELEASES` to `"false"` in the hub's `environment` in `compose.yaml`. ([#302](https://github.com/jameswyse/fleetfrog/pull/302))
- Find and read your OpenCode sessions, and count them in Usage, as with your other agents. ([#325](https://github.com/jameswyse/fleetfrog/pull/325))
- Find and read your Pi Coding Agent sessions, and count them in Usage, as with your other agents. ([#319](https://github.com/jameswyse/fleetfrog/pull/319))
- An agent or script that knows a project's ID can read its decisions, results and problems with `read`. Before, only `locate` returned them. ([#314](https://github.com/jameswyse/fleetfrog/pull/314))
- `history-search` can search what was said between two days, with `from` and `to`. ([#318](https://github.com/jameswyse/fleetfrog/pull/318))
- `history-session` says which tool calls failed and where the agent compacted the conversation. It marks the failures the tool recorded, to tell them from those FleetFrog guessed from the output. ([#299](https://github.com/jameswyse/fleetfrog/pull/299))
- Conversation and Timeline show which tool calls failed, were denied, were cancelled or timed out, and where the agent compacted the conversation. A compaction's summary no longer counts as one of your prompts. Agents send this for existing sessions too, in the background after they update. ([#299](https://github.com/jameswyse/fleetfrog/pull/299))
- Records, problems and Library versions link to the session that saved them more often. When an agent saves from a script and hides the reply, FleetFrog now finds the session by the text it wrote. Things saved before this update get their links too. When FleetFrog can't tell which session saved a Library item, the item now says so. ([#275](https://github.com/jameswyse/fleetfrog/pull/275))
- **Sessions** lists the sessions that were active most recently first, so a long conversation you used today is under Today. The date filter finds every session that was under way on the dates you choose. **View** can order the list by when sessions started, show the sessions agents started as rows of their own, and add columns for how long each session lasted and how long the agent worked. ([#296](https://github.com/jameswyse/fleetfrog/pull/296))
- `history-usage` answers are much shorter, so they use less of an agent's context. `topSessions` is one list instead of two, set `by` to `agent` for the totals that were in `agents`, and pass `series` for each group's tokens and cost over time. ([#326](https://github.com/jameswyse/fleetfrog/pull/326))
- When a machine sends a session again, you can keep reading the earlier version until the new one has fully arrived, and links to a message still open it if it has moved. The summary Claude Code writes when it compacts a conversation no longer counts as a prompt. ([#316](https://github.com/jameswyse/fleetfrog/pull/316))
- Ask an agent which repos have work that isn't committed or pushed, on every machine. The new `repos` tool and command list those copies, and `read` and `locate` now show the state of each copy. ([#280](https://github.com/jameswyse/fleetfrog/pull/280))
- Search sessions for only what a person, an agent or a tool wrote with `saidBy`. `history-search` in one session now starts from the newest match and gives each match's time. `history-usage` names projects and machines and links to its top sessions, and `machines` shows which version of FleetFrog each one runs. ([#280](https://github.com/jameswyse/fleetfrog/pull/280))
- When T3 Code has copied a conversation, the Timeline tab and `history-timeline` show what each prompt used across every copy, and the total matches Usage. ([#280](https://github.com/jameswyse/fleetfrog/pull/280))

### Patch Changes

- Searching for what you said no longer finds the updates T3 Code sends about delegated tasks, pull requests and other threads. ([#320](https://github.com/jameswyse/fleetfrog/pull/320))
- Archived copies of a repository appear in projects, the MCP server and the CLI only for admins. ([#317](https://github.com/jameswyse/fleetfrog/pull/317))
- A deleted version in Trash opens that version, so you can check it before you restore it. ([#279](https://github.com/jameswyse/fleetfrog/pull/279))
- The demo includes a conversation with an earlier copy. ([#301](https://github.com/jameswyse/fleetfrog/pull/301))
- The demo's sessions show which tool calls failed, and agents connected to the demo can ask about them. ([#327](https://github.com/jameswyse/fleetfrog/pull/327))
- Repos and the `repos` tool no longer call a copy clean when a detached HEAD holds commits that no branch, tag or remote has. They count as commits to push. Machines report them once their agent updates. ([#291](https://github.com/jameswyse/fleetfrog/pull/291))
- Show how full each disk is on a machine's page, how much it changed in the last week and when it would fill, instead of a chart of disk use. The hub starts recording each disk when you update it, so the forecast needs four days to appear. ([#294](https://github.com/jameswyse/fleetfrog/pull/294))
- Link to the rewritten documentation from the dashboard and the hub's messages. ([#269](https://github.com/jameswyse/fleetfrog/pull/269))
- The hub stores a backlog of sessions several times faster on a small server, such as the first upload from a new machine. ([#288](https://github.com/jameswyse/fleetfrog/pull/288))
- Records, problems and Library items load faster when the hub has a large history. ([#285](https://github.com/jameswyse/fleetfrog/pull/285))
- Stop session searches timing out in a long history with copied conversations. ([#283](https://github.com/jameswyse/fleetfrog/pull/283))
- Saving to the Library works after you restore only its files. ([#304](https://github.com/jameswyse/fleetfrog/pull/304))
- The Library takes less space in the database, and large text files save faster. ([#307](https://github.com/jameswyse/fleetfrog/pull/307))
- The hub no longer reads large messages from an agent it doesn't know. A removed machine's agent still says to pair it again. ([#295](https://github.com/jameswyse/fleetfrog/pull/295))
- The hub no longer sends the archive or the repos trash to the dashboards of people who aren't admins. They no longer see repos that are only in the archive in the Audit log's **Repository** filter. ([#295](https://github.com/jameswyse/fleetfrog/pull/295))
- Signing in through a provider keeps an existing account with the same email only when the provider sends `email_verified` as `true`. People who already sign in through the provider see no change. ([#295](https://github.com/jameswyse/fleetfrog/pull/295))
- Searching sessions in the dashboard is quicker, most of all on a small server, because the hub no longer repeats the search to count what it found. A search for a common word with a project and an agent filter no longer runs out of time. ([#309](https://github.com/jameswyse/fleetfrog/pull/309))
- Search inside an open session, and step through every place the text appears. The count now includes each place, not each message. A search result opened in a new tab, or reloaded, keeps the matching words highlighted, and so does a link an agent gives you to something it found. A session's own page shows its whole title. ([#284](https://github.com/jameswyse/fleetfrog/pull/284))
- If something unexpected goes wrong in the hub's background work, such as reading new sessions or counting usage, it logs the error and tries again. Before, that work stopped until the hub restarted. ([#298](https://github.com/jameswyse/fleetfrog/pull/298))
- Turning on Tailscale sign-in links your Tailscale login to the account you're using, and shows you the login first. Signing in through Tailscale no longer joins an account that's linked to a sign-in provider. It says to sign in the way you did before. People who already sign in through Tailscale see no change. ([#300](https://github.com/jameswyse/fleetfrog/pull/300))
- `history-usage` says which days and time zone it covered. ([#320](https://github.com/jameswyse/fleetfrog/pull/320))
- In Usage, a session that cost more over its whole life than in the chosen dates shows both amounts. `history-usage` returns the whole cost as `wholeCost`. ([#284](https://github.com/jameswyse/fleetfrog/pull/284))
- DeepSeek and Grok Build sessions that T3 Code started now sit beneath the session that started them, with a title from their task. Conversation shows the task without **Show more**. ([#290](https://github.com/jameswyse/fleetfrog/pull/290))

## 1.0.0

### Major Changes

- FleetFrog 1.0 starts with a new PostgreSQL database, so a 0.x installation can't be upgraded. Install it with the [hosting guide](https://github.com/jameswyse/fleetfrog/blob/main/docs/hosting.md), then pair each machine again with the command from **Fleet › Add machine**. Keep the old hub's data until you're happy with the new one. If your old container follows the `latest` tag, pin it first, because it can't start on 1.0. ([#51](https://github.com/jameswyse/fleetfrog/pull/51))

### Minor Changes

- The audit log in Settings replaces Activity. It records repo actions and changes to projects, machines, clients, accounts and settings for a year. ([#51](https://github.com/jameswyse/fleetfrog/pull/51))
- **Fleet** is now the first page. It shows which machines are online and how busy and full they are. Each machine has a page of its own with its hardware, charts, repos, cost and settings. You can group machines and choose their icons. ([#51](https://github.com/jameswyse/fleetfrog/pull/51))
- Keep the files your agents finish, such as reports, images and 3D models, in the Library. It keeps every version, links each item to its project and session, and holds deleted items for 30 days. ([#51](https://github.com/jameswyse/fleetfrog/pull/51))
- Let your agents use FleetFrog over [MCP](https://github.com/jameswyse/fleetfrog/blob/main/docs/mcp.md) or with [fleetfrog-cli](https://github.com/jameswyse/fleetfrog/blob/main/docs/cli.md). They can pick up a project's decisions and known problems, search earlier sessions and save files. You choose what each client can see and change, and can revoke it at any time. ([#51](https://github.com/jameswyse/fleetfrog/pull/51))
- Run the hub and PostgreSQL 18 from one Compose file. A code from the hub's container creates the first account, so nobody else on the network can claim a new hub. The `1` image tag gets every 1.x release. The hub saves a copy of the database before an upgrade changes it, and `fleetfrog-hub` has commands to back up, restore and undo an upgrade. ([#51](https://github.com/jameswyse/fleetfrog/pull/51))
- Bring a project's repos, folders, services and sessions together, whichever machine or tool the work happened on. Its page shows its repos on each machine, the decisions and results that still apply, open problems, recent sessions and usage. You and your agents can both add to it. ([#51](https://github.com/jameswyse/fleetfrog/pull/51))
- **Repos** shows repository names, host icons and open pull requests, and a repo you select opens beside the grid. Deleted checkouts, branches and stashes are on the same Trash page as deleted Library items. ([#51](https://github.com/jameswyse/fleetfrog/pull/51))
- Find and read your Codex, Claude Code, DeepSeek Harness and Grok Build sessions from every machine. Search their messages and tool calls, and see where a session's time and cost went and which session started which. The agent hides the credentials it recognises before a session leaves the machine. Collection is on by default. To keep a machine's sessions on it, run `fleetfrog deny sessions` there before you pair it. ([#51](https://github.com/jameswyse/fleetfrog/pull/51))
- FleetFrog no longer finds folders or active threads through T3 Code. Add those folders in the machine's settings. Before you archive a checkout, check that no agent is working in it. ([#51](https://github.com/jameswyse/fleetfrog/pull/51))
- See what your agents' work would cost at API list prices by project, machine, model, agent or day, and how much of each Claude, Codex and Grok Build plan you've used. ([#51](https://github.com/jameswyse/fleetfrog/pull/51))

## 0.11.4

### Patch Changes

- Build with pnpm 12.24.0 and refresh runtime dependencies and build tooling. ([#48](https://github.com/jameswyse/fleetfrog/pull/48))

## 0.11.3

### Patch Changes

- Run on Node.js 26.13.1 and refresh runtime dependencies and build tooling. ([#40](https://github.com/jameswyse/fleetfrog/pull/40))
- Stop a stalled T3 Code release check from blocking later checks, and report a dashboard socket the hub can't replace as a startup error. Requests from a deleted account now show it as signed out, and a fetch or pull that includes a machine that's no longer paired says so, instead of failing with an internal error. ([#44](https://github.com/jameswyse/fleetfrog/pull/44))
- Keep agent sessions, actions, updates and settings consistent when requests overlap or are cancelled. A reconnecting agent no longer appears offline or loses its connection, cancelling a request no longer stops a saved batch from being sent, and two people changing sign-in settings at once no longer undo each other. ([#43](https://github.com/jameswyse/fleetfrog/pull/43))
- Keep the current avatar or sign-in button icon when replacing it fails, and keep removing old activity after a failed clean-up pass. ([#42](https://github.com/jameswyse/fleetfrog/pull/42))

## 0.11.2

### Patch Changes

- Run on Node.js 26.13.0 and refresh runtime dependencies and build tooling. ([#39](https://github.com/jameswyse/fleetfrog/pull/39))

## 0.11.1

No changes in this release.

## 0.11.0

### Patch Changes

- d0b09d5: Report the same changed-file count in the demo's skipped pulls as the agents and the dashboard do, leaving out untracked files.
- 790dfe2: Stop the demo listing a main checkout among a linked worktree's worktrees. Like the agents, it now lists linked worktrees only from the main checkout.

## 0.10.3

### Patch Changes

- 645f06b: Base the hub image on Debian 13 slim instead of the pnpm build image, so it carries 23 fewer OS packages and none of the 3 critical and 49 high fixable vulnerabilities Trivy reports in the 0.10.2 image.

## 0.10.2

### Patch Changes

- ee157f1: Reject TLS certificates issued through the compromised eMudhra CAs. The hub and the TypeScript agent pin Node.js 26.12.1, and the Rust agent uses rustls-webpki 0.103.16 and webpki-roots 1.0.10.

## 0.10.1

### Patch Changes

- 25ee5df: Refresh runtime dependencies, build tooling and the Rust toolchain.

## 0.10.0

### Minor Changes

- ce758cf: Store the branches to ignore when tidying for the whole fleet.

### Patch Changes

- 15fa54a: Run on Node.js 26.12.0 and build with pnpm 12.13.0.

## 0.9.0

### Minor Changes

- 91e0ee6: Check GitHub hourly for T3 Code releases and ask agents to update T3 Code.

## 0.8.1

No changes in this release.

## 0.8.0

No changes in this release.

## 0.7.0

### Minor Changes

- 168a425: Run the hub with `FLEETFROG_DEMO=1` to explore the dashboard with five simulated machines and their repositories. Fetching, pulling, cloning and the other actions change the simulated repositories, and the hub keeps nothing and doesn't accept agents while in demo mode.

### Patch Changes

- 11bf0a8: Refresh runtime dependencies, build tooling, Node.js and the Rust toolchain.

## 0.6.1

### Patch Changes

- 57cb148: Refresh runtime dependencies and build tooling, including fixes for vulnerable development dependencies.

## 0.6.0

### Minor Changes

- 2b0e49a: Pin repositories to the top of the Projects page, sort by name, recent commits or what needs attention, and group repositories into named groups or by owner, with fetch, pull, clone and rescan for a whole group.
- 597b8a7: Discard a checkout's uncommitted changes from its More menu, and choose to discard rather than stash changes when switching branches or removing a worktree. Discarded changes go to Cleanup → Trash, where they can be restored until the Trash is emptied. Discarding needs the cleanup tier. Group actions no longer offer Rescan.
- 3c18a69: Drag repositories onto Pinned, a group or back to their own section, and drag groups to reorder them. Choose a different folder for any repository when cloning a group. Pins, groups and other Projects layout changes now stay in step across tabs and devices instead of overwriting each other.

### Patch Changes

- 8f1765c: Run the hub on loopback under `pnpm dev`, and pass `FLEETFROG_*` settings through to development servers. Set `FLEETFROG_HOST=0.0.0.0` to pair agents on other machines.

## 0.5.3

### Patch Changes

- 1632469: Refuse a batch of more than 1000 runs, a request naming more than 1000 branches or stashes, a branch name that could pass as a Git option, a password longer than 256 characters, or an email longer than 254.
- 818f708: Cut text an agent reports to 4096 characters and lists to 5000 items, and keep at most 5000 checkouts for a machine, so one compromised agent can't fill the hub's database or every dashboard's memory.
- 1632469: Run the hub image's Node by its full path, with pnpm's writable folder off PATH.
- 1632469: Hash passwords at the scrypt cost OWASP recommends. Existing passwords still work and move to the new cost when they're next set.
- 1632469: Limit request bodies and WebSocket messages, so a flood of large ones can't take the hub's memory.
- 355f646: Add FLEETFROG_HOST, the address the dashboard and agent ports listen on, such as 127.0.0.1 behind a reverse proxy on the same host.
- 1632469: Ignore a sign-in provider's picture unless it's a web address, since every viewer's browser fetches it.
- 1632469: Send security headers with every dashboard response: a Content-Security-Policy that runs only the dashboard's own scripts, no framing by other sites, no referrer, and no content sniffing.

## 0.5.2

No changes in this release.

## 0.5.1

No changes in this release.

## 0.5.0

### Minor Changes

- d5c5bb8: Profile is now Profile & Settings, where you can choose a light, dark or system theme and blur email addresses and usernames from services such as GitHub while sharing your screen. Pointing at a blurred detail shows it. The hub saves these for each user, and one set for everyone while sign-in is off, so they follow you to other browsers. The account menu also offers the theme, and with sign-in off the settings are under Appearance.

## 0.4.0

### Minor Changes

- 5c76c49: Sign people in through Tailscale when the hub runs behind Tailscale Serve, as compose.tailscale.yaml sets up.
- dc7f86e: Run the hub on a tailnet with compose.tailscale.yaml, whose Tailscale sidecar serves it over HTTPS and gives pairing codes its tailnet address.

### Patch Changes

- 8df8a24: Stop within a few seconds while agents or dashboards are connected, instead of waiting until Docker kills the hub.

## 0.3.1

No changes in this release.

## 0.3.0

### Minor Changes

- 85dd92d: Let people sign in with passwords and through an OpenID Connect provider at the same time, each turned on and off by itself, and give the provider sign-in button the icon from the provider website or an uploaded one.

## 0.2.0

### Minor Changes

- 25bb9d5: Add dashboard sign-in with email and password, admin and user roles, and FLEETFROG_AUTH_MODE=none to turn sign-in off.
- 45cdda0: Add dashboard sign-in through an OpenID Connect provider such as Authentik, with optional groups for admins and for who can sign in.
- e0311c6: Record who started each action and made each change.

## 0.1.1

### Patch Changes

- e26d3b3: Show which machines run an older agent than the hub in Settings › Fleet, and update them to the hub's version from there or from a machine's page.
- 2b33ebe: Offer to update an agent only when its machine's owner allows updates, and list agent updates among what each machine allows.

## 0.1.0

### Minor Changes

- 17c1b9f: Read T3 Code on each machine: show its project names and icons for repositories, and add Settings › Integrations › T3 Code with switches, what each machine's agent found, and a warning when T3 Code's database schema differs from the one FleetFrog was built for.
- 4674765: Publish the hub image to GitHub's container registry as ghcr.io/jameswyse/fleetfrog-hub.

### Patch Changes

- 191f88c: Stop the History page from disconnecting the dashboard, and repair Archive folder changes recorded before the folder was set per machine.
- 6e10590: Build the hub's Docker image on pnpm's base image, with the pnpm and Node.js versions pinned in devEngines.
