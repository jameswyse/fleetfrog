# @fleetfrog/protocol

## 2.2.0

No changes in this release.

## 2.1.0

No changes in this release.

## 2.0.0

### Minor Changes

- Choose from over 4,000 logos for machines, groups and projects, including Apple, FleetFrog and coding agents. Find them by name, abbreviation or category in the dashboard, CLI and MCP. ([#934](https://github.com/jameswyse/fleetfrog/pull/934))
- Choose from 56 device drawings for machines, groups and projects. Find them by name or use terms such as Wi-Fi, storage and smart home. ([#937](https://github.com/jameswyse/fleetfrog/pull/937))
- Improve Library browsing with linked folder paths, pinned items first, sortable list headings, column icons, and more column choices. Open files in a standalone tab and go directly to a project from its folder. ([#916](https://github.com/jameswyse/fleetfrog/pull/916))

### Patch Changes

- Find Library files by who saved them. Add comments to files and folders, keep track of the version each comment refers to and review requests from agents to delete someone else's comment. ([#908](https://github.com/jameswyse/fleetfrog/pull/908))
- Remove the running process count from machine details and the `machines-list` tool. It included idle coding agents and background helpers. ([#861](https://github.com/jameswyse/fleetfrog/pull/861))
- Download any Library folder as a zip from its menu. ([#913](https://github.com/jameswyse/fleetfrog/pull/913))

## 1.6.0

### Minor Changes

- Add a read-only API at `/mobile/v1` for fleet status, usage, sessions, projects and pull requests. Approve each connection in the browser and revoke it under Connected devices in your profile. ([#835](https://github.com/jameswyse/fleetfrog/pull/835))

### Patch Changes

- Show the whole Claude Code request when it mentions a skill partway through, and count the skill as loaded. ([#845](https://github.com/jameswyse/fleetfrog/pull/845))
- Folders already allowed for sending now include hidden files, `.env`, key files and files Git ignores. FleetFrog skips Git metadata, recognised build folders and links. Coding agents can see each machine's ID and allowed folders. ([#842](https://github.com/jameswyse/fleetfrog/pull/842))

## 1.5.0

### Minor Changes

- Ask to clear build files from copies or worktrees through the CLI or MCP. One approval covers all selected folders and keeps the code. ([#718](https://github.com/jameswyse/fleetfrog/pull/718))
- Let CLI and MCP clients read earlier records, link decisions to messages, edit and separate problems, and organise projects. Owners approve requests to dismiss or reopen problems, delete project groups and move sessions. ([#752](https://github.com/jameswyse/fleetfrog/pull/752))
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
- Admins can see their alerts in a Mac's menu bar. The frog turns yellow until you open the menu, and choosing an alert opens it on the dashboard. ([#734](https://github.com/jameswyse/fleetfrog/pull/734))
- Merge duplicate problems from the dashboard, CLI or MCP. Both IDs keep working, and you can separate the original reports again. ([#701](https://github.com/jameswyse/fleetfrog/pull/701))
- See active and past alerts on a new Alerts page, and dismiss the ones you don't need to act on. Agents can dismiss alerts too, and `fleetfrog alerts --past` includes the ones that have ended. ([#735](https://github.com/jameswyse/fleetfrog/pull/735))
- Choose which services appear first on a project from Resources, the CLI or MCP. ([#701](https://github.com/jameswyse/fleetfrog/pull/701))
- Give problems a short title and an optional description. Search descriptions and add missing details when reporting a problem again. ([#763](https://github.com/jameswyse/fleetfrog/pull/763))
- Add short updates to problems in the dashboard, CLI and MCP. Writers can edit and delete their own updates. Merging problems keeps both sets of updates in order. ([#773](https://github.com/jameswyse/fleetfrog/pull/773))
- Browse, fix and merge problems across projects in Projects › Problems. Search and filter problems by status and sort them by reports or recency in the dashboard, CLI and MCP. ([#750](https://github.com/jameswyse/fleetfrog/pull/750))
- See when each plan limit reset, whether it came early and how much was left, under **Recent resets** on the Limits page. Agents get the same record from `limits-show`, and so does `fleetfrog limits show`. ([#740](https://github.com/jameswyse/fleetfrog/pull/740))
- Show copies under the current name in the Repos grid when GitHub confirms a rename by the same owner. Each copy keeps its own remote. ([#724](https://github.com/jameswyse/fleetfrog/pull/724))
- Review ignored files before deleting worktrees in Repos → Clean up. If any change after review, FleetFrog keeps that worktree and continues with the others. You can close the review while removals finish. ([#695](https://github.com/jameswyse/fleetfrog/pull/695))
- Find sessions in the dashboard, CLI and MCP even if you remember the words in a different order. When the exact phrase finds nothing, FleetFrog looks for all the words in one entry. ([#688](https://github.com/jameswyse/fleetfrog/pull/688))
- Archive a repo on a shared drive and restore it on another machine from Repos, the CLI or MCP. Review generated folders before saving. FleetFrog checks the copy and Git bundle before moving the original to Trash on its own disk. ([#784](https://github.com/jameswyse/fleetfrog/pull/784))
- Administrators can turn OpenTelemetry tracing on and off in Settings, check where the hub sends traces and open the trace viewer. Set the receiver on the hub before switching tracing on. ([#828](https://github.com/jameswyse/fleetfrog/pull/828))
- Turn an alert off for one disk, machine or integration, or everywhere, from its menu on the Alerts page or in **Settings › Alerts**. Agents can turn alerts off and on too. ([#736](https://github.com/jameswyse/fleetfrog/pull/736))

### Patch Changes

- See each machine's agent version and permissions in Settings. Signed-in admins can change permissions across machines and review requests from CLI and MCP clients. Allow management on the machine before changing permissions. ([#822](https://github.com/jameswyse/fleetfrog/pull/822))
- Chart GPU use for the last hour, day or week and include it in machine history and prompt timelines when the agent reports it. ([#759](https://github.com/jameswyse/fleetfrog/pull/759))
- Show which Docker items were deleted, which were left and which still need checking after a clean-up request. Let admins know if Docker refuses a deletion after they leave the page. ([#803](https://github.com/jameswyse/fleetfrog/pull/803))
- Group session collection settings by machine and let admins switch all supported agents on or all agents off together. ([#698](https://github.com/jameswyse/fleetfrog/pull/698))
- Show the share of prompt tokens read from cache in Usage, CSV exports, the CLI and MCP. ([#815](https://github.com/jameswyse/fleetfrog/pull/815))
- Warn about a disk at 90% full only when it has under 100 GB free, or at 97% full whatever its size. ([#732](https://github.com/jameswyse/fleetfrog/pull/732))
- Show who last reported a problem when the linked session belongs to an earlier report. Use the current machine name in Library rows and item details after a rename. When the CLI renews access on a paired machine, fill in missing machine names on earlier saves, archives and project records from that sign-in. ([#829](https://github.com/jameswyse/fleetfrog/pull/829))
- Show who created each Boat sandbox and let you search by their name or email. ([#710](https://github.com/jameswyse/fleetfrog/pull/710))
- Let a machine opt in to dashboard permission changes when pairing, from the Mac menu bar or with `fleetfrog agent allow management`. Management starts off. ([#821](https://github.com/jameswyse/fleetfrog/pull/821))
- Show the account number from the Mac menu in limit reset notifications when a provider has several accounts. ([#765](https://github.com/jameswyse/fleetfrog/pull/765))
- Show the cost of Gemini Carbon, Neon and Hydrogen in Antigravity sessions. ([#731](https://github.com/jameswyse/fleetfrog/pull/731))
- From this version on, agents keep the working version if an update crashes or the computer restarts before the new agent has stayed connected for two minutes. Fleet shows why and waits for you to retry. ([#694](https://github.com/jameswyse/fleetfrog/pull/694))
- See which pull requests need a review or are ready to merge, compare changes and open the latest session in a checkout. Choose columns, row height and grouping by repo in Pull requests. ([#764](https://github.com/jameswyse/fleetfrog/pull/764))
- Show Docker storage totals and review stopped containers and unused resources across machines in one clean-up window. Stopped containers, volumes and images without a confirmed registry source start unselected. ([#816](https://github.com/jameswyse/fleetfrog/pull/816))
- Show the app and machine an agent reported when FleetFrog can't link a Library save, archive, decision, result or problem to a session. The Library machine filter includes these saves. ([#824](https://github.com/jameswyse/fleetfrog/pull/824))
- Show which GitHub repos changed owners on Pull requests and how to update their remotes. ([#771](https://github.com/jameswyse/fleetfrog/pull/771))

## 1.4.0

### Minor Changes

- Clone a GitHub repo onto selected machines from Repos, the CLI or MCP, even when no machine has a copy yet. ([#651](https://github.com/jameswyse/fleetfrog/pull/651))
- In Repos → Clean up, measure repo folders on selected machines, choose worktrees and main copies, then review what to remove. You can also clear build files and keep the code. ([#675](https://github.com/jameswyse/fleetfrog/pull/675))

### Patch Changes

- Show how many repos are still waiting for a GitHub reading after a restart. Only warn about repos GitHub refused to read. ([#682](https://github.com/jameswyse/fleetfrog/pull/682))
- Remember a saved web page's ticks and other localStorage values across versions and devices. ([#674](https://github.com/jameswyse/fleetfrog/pull/674))

## 1.3.0

### Minor Changes

- Let individual MCP clients and CLI tokens change settings such as model and GitHub Actions runner prices, scanning intervals and machine groups when you allow it. ([#557](https://github.com/jameswyse/fleetfrog/pull/557))
- Let authorised clients pull and clone repos, switch branches without discarding changes and stash changes. Recheck the checkout on the machine before changing working files. ([#571](https://github.com/jameswyse/fleetfrog/pull/571))
- Group MCP tools by task. Refresh your client's tools and update saved instructions to use names such as `projects-find`, `sessions-list` and `library-show`. Use `library-display` to show an item in chat and `repos-list` to include clean working copies. ([#562](https://github.com/jameswyse/fleetfrog/pull/562))
- Find open pull requests, direct review requests and local branches in Repos or with `repos-list`. In the grid, choose **View** then **Sessions** to compare the latest session on each machine. ([#559](https://github.com/jameswyse/fleetfrog/pull/559))
- Sessions show the title that Codex, Claude Code, DeepSeek Harness or Pi gave them, or that you gave them there, instead of the opening request. Codex sessions you already have get their titles straight away. Others get theirs after you next use them. ([#511](https://github.com/jameswyse/fleetfrog/pull/511))

### Patch Changes

- The CLI and MCP name unpushed branches and point you to the machine where FleetFrog last saw unfinished work. If two machines have the same name, use the ID in the hint. ([#616](https://github.com/jameswyse/fleetfrog/pull/616))
- Repos can load large fleets over slow connections without repeatedly restarting the download. ([#455](https://github.com/jameswyse/fleetfrog/pull/455))
- Find edits, commits to push, branches without an upstream and stashes across machines in Repos. ([#556](https://github.com/jameswyse/fleetfrog/pull/556))
- Fleet shows attached writable Mac drives and Linux LVM thin pools the agent can read. It counts shared space once and warns if the filesystem containing your home folder is nearly full, even when the pool has space. ([#628](https://github.com/jameswyse/fleetfrog/pull/628))
- Compare plan limits across accounts. Open an account to see its folders, exact reset times and when FleetFrog last checked it. ([#536](https://github.com/jameswyse/fleetfrog/pull/536))
- Fleet, Library, Sessions and Usage open and reconnect faster on large fleets. They download repository counts without the details of every working copy. ([#442](https://github.com/jameswyse/fleetfrog/pull/442))
- In Local work, see recent edits and stashes first. Linked worktrees show the same stashes. Update the agent to get the new order. ([#658](https://github.com/jameswyse/fleetfrog/pull/658))
- Before discarding changes, FleetFrog rechecks the repo, branch, commit and, when available, the full list of changed files. When switching branches, preview files that would be replaced and see which changes Git kept. ([#616](https://github.com/jameswyse/fleetfrog/pull/616))
- Run `fleetfrog ssh <machine>` to connect using your OpenSSH settings. FleetFrog uses the machine's configured SSH name or falls back to its hostname. See both with `fleetfrog machines show <name>`. ([#616](https://github.com/jameswyse/fleetfrog/pull/616))
- Usage estimates the cost of Gemini 3.5 Flash sessions at the model's list price. ([#646](https://github.com/jameswyse/fleetfrog/pull/646))
- Fleet groups Boat CI runners in one expandable row and shows Fly.io Sprite limits. Compact rows show CPU and memory capacity when usage is unavailable. Fleet now says when a connected provider returns no machines. ([#504](https://github.com/jameswyse/fleetfrog/pull/504))
- Preview where a repo will move when its folder is a symbolic link. Git repair instructions include the worktree path when known. FleetFrog checks for commits and paused Git operations before removing a worktree. ([#616](https://github.com/jameswyse/fleetfrog/pull/616))
- See how many coding agent processes are running under the same user account as FleetFrog on each machine, including Grok Build on Linux. The count includes idle processes and doesn't trigger alerts. ([#636](https://github.com/jameswyse/fleetfrog/pull/636))
- Keep showing pull requests after a GitHub repo changes its name. In Settings, see which copies still use the old name and copy the command to update each one. ([#570](https://github.com/jameswyse/fleetfrog/pull/570))
- Keep uncommitted and unpushed work visible with its last reading when a checkout becomes unavailable. Reconnect the drive or check the folder permissions to refresh it. You can also forget the checkout without touching its files. ([#560](https://github.com/jameswyse/fleetfrog/pull/560))
- Group awake CI runners and inactive cloud sandboxes in separate rows in Fleet. ([#547](https://github.com/jameswyse/fleetfrog/pull/547))

## 1.2.0

No changes in this release.

## 1.1.0

No changes in this release.

## 1.0.0

### Major Changes

- FleetFrog 1.0 starts with a new PostgreSQL database, so a 0.x installation can't be upgraded. Install it with the [hosting guide](https://github.com/jameswyse/fleetfrog/blob/main/docs/hosting.md), then pair each machine again with the command from **Fleet › Add machine**. Keep the old hub's data until you're happy with the new one. If your old container follows the `latest` tag, pin it first, because it can't start on 1.0. ([#51](https://github.com/jameswyse/fleetfrog/pull/51))

## 0.11.4

### Patch Changes

- Build with pnpm 12.24.0 and refresh runtime dependencies and build tooling. ([#48](https://github.com/jameswyse/fleetfrog/pull/48))

## 0.11.3

### Patch Changes

- Run on Node.js 26.13.1 and refresh runtime dependencies and build tooling. ([#40](https://github.com/jameswyse/fleetfrog/pull/40))

## 0.11.2

### Patch Changes

- Run on Node.js 26.13.0 and refresh runtime dependencies and build tooling. ([#39](https://github.com/jameswyse/fleetfrog/pull/39))

## 0.11.1

No changes in this release.

## 0.11.0

No changes in this release.

## 0.10.3

No changes in this release.

## 0.10.2

No changes in this release.

## 0.10.1

### Patch Changes

- 25ee5df: Refresh runtime dependencies, build tooling and the Rust toolchain.

## 0.10.0

No changes in this release.

## 0.9.0

No changes in this release.

## 0.8.1

No changes in this release.

## 0.8.0

No changes in this release.

## 0.7.0

### Patch Changes

- 11bf0a8: Refresh runtime dependencies, build tooling, Node.js and the Rust toolchain.

## 0.6.1

### Patch Changes

- 57cb148: Refresh runtime dependencies and build tooling, including fixes for vulnerable development dependencies.

## 0.6.0

No changes in this release.

## 0.5.3

No changes in this release.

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

No changes in this release.

## 0.1.0

### Patch Changes

- 43119c2: Report which agent runs a machine, and allow agents that don't run on Node.
