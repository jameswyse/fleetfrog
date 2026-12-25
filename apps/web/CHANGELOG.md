# @fleetfrog/web

## 1.2.0

### Minor Changes

- Fleet shows whether a machine is online with a dot on its picture, and session lists show each session's providers beside its title and a picture of its machine. The **Status** and **Provider** columns are off to make room: turn them on in the **View** menu. ([#361](https://github.com/jameswyse/fleetfrog/pull/361))
- Find your way around long sessions: prompts are grouped by day, messages from other agents are folded, and the sessions a prompt started are listed under it. ([#343](https://github.com/jameswyse/fleetfrog/pull/343))
- The lists beside an open machine or project now look like the first column of Fleet and Projects, and follow the row height you chose there. The small gauges beside each machine are gone. ([#349](https://github.com/jameswyse/fleetfrog/pull/349))
- Update your agents from the header: when some are out of date, the status menu has a button that updates them. An agent older than the hub is now called "Agent out of date" everywhere. ([#328](https://github.com/jameswyse/fleetfrog/pull/328))
- Open saved web pages in the Library and in chats, with a button to read their source. Scripts are off until you enable them, and never run in chats. If your proxy has its own sign-in page, let everything under `/library-pages` through without it. ([#339](https://github.com/jameswyse/fleetfrog/pull/339))
- See pull requests from all of your GitHub organisations. **Settings › GitHub** lists each owner of your repos that the hub can't read yet, with a link that creates a token for it. If GitHub stops accepting one token, the others keep working and a notice names the owner. Your existing connection keeps working. ([#330](https://github.com/jameswyse/fleetfrog/pull/330))
- Find your way around Settings: its pages are in groups, with a search box, and your profile is among them. If the last backup failed, the list says so. Actions that are still running have moved to a tab in the audit log, and its filters to a **Filter** menu. ([#347](https://github.com/jameswyse/fleetfrog/pull/347))
- Show the other providers a session's nested sessions used, beside its own. ([#337](https://github.com/jameswyse/fleetfrog/pull/337))
- Settings pages and machine settings use the tinted headings from Fleet, show warnings and failures more clearly, and say less. Replacing the Boat key and changing the backup bucket now open from a button. ([#354](https://github.com/jameswyse/fleetfrog/pull/354))
- Project records, problems and the Library usually update within two seconds when an agent, or another of your devices, changes them. Settings › Clients updates when a client signs in or out. ([#345](https://github.com/jameswyse/fleetfrog/pull/345))
- See CPU, memory, network speed and temperature change every two seconds on Fleet and a machine's page. Figures that stop arriving are marked. Update each machine's agent to get live readings. ([#342](https://github.com/jameswyse/fleetfrog/pull/342))
- See more about your Boat sandboxes on Fleet. **Cloud sandboxes** is now a group like your machine groups, with each sandbox's CPU, memory and disk use, when it stops, and what it costs. Sandboxes that ended in the last 24 hours stay listed, with how long they ran and the most CPU and memory they used. Filter to the group, or move it among your own groups in **Manage groups**. ([#341](https://github.com/jameswyse/fleetfrog/pull/341))
- Ignore a GitHub organisation you don't want to connect in Settings › GitHub, so FleetFrog stops asking for a token for it. ([#363](https://github.com/jameswyse/fleetfrog/pull/363))
- A dashboard left in a background tab, or on a laptop you've closed, no longer makes your machines check Git more often or the hub keep reading GitHub. They speed up again when you come back to it. After you upgrade, reload any dashboard you left open, so that the hub can tell when you're looking at it. ([#333](https://github.com/jameswyse/fleetfrog/pull/333))
- The session lists, an open session, Usage and your limits update a few seconds after an agent does something, instead of every 30 seconds or every minute. ([#350](https://github.com/jameswyse/fleetfrog/pull/350))
- Give each group on Fleet and Projects, and each day on Sessions, a tinted heading joined to its rows. ([#336](https://github.com/jameswyse/fleetfrog/pull/336))
- New accounts start with a more useful view of each page. Fleet shows network speed and temperature and hides empty groups, Projects leaves out services, the Library shows a grid, Sessions is compact with each session's duration and working time, and Usage shows every token column. Views you've changed stay as they are, and Reset view gives you the new ones. ([#369](https://github.com/jameswyse/fleetfrog/pull/369))
- See a machine's network speed and CPU temperature on its Overview, now and over the last hour, day or week. Coding agents get the latest figures too. Update each machine's agent to start collecting them. ([#332](https://github.com/jameswyse/fleetfrog/pull/332))
- Show network speed and CPU temperature on Fleet: turn on their columns in the **View** menu. ([#349](https://github.com/jameswyse/fleetfrog/pull/349))

### Patch Changes

- Use the tinted headings on Repos, the Library, Usage, and each project's and machine's page, so lists and tables stand apart from what surrounds them. ([#352](https://github.com/jameswyse/fleetfrog/pull/352))
- Name the GitHub interval in Settings after when it applies, and stop saying a cancelled clone failed. ([#364](https://github.com/jameswyse/fleetfrog/pull/364))
- Keep the numbers beside long lists of prompts on one line. ([#335](https://github.com/jameswyse/fleetfrog/pull/335))
- Keep the controls and search boxes you reach from the keyboard clear of the header on Fleet, Projects, Sessions, Library, Usage, and a project's or machine's page. Stop Sessions scrolling sideways on a small screen with large text. ([#346](https://github.com/jameswyse/fleetfrog/pull/346))
- Stop Usage scrolling sideways on a small screen with large text. ([#357](https://github.com/jameswyse/fleetfrog/pull/357))
- Show the result of an action, such as Copy SSH command or Fetch, in the corner instead of moving the page. ([#356](https://github.com/jameswyse/fleetfrog/pull/356))
- Show a Raspberry Pi's model in Fleet instead of the name of its processor. ([#365](https://github.com/jameswyse/fleetfrog/pull/365))
- Show the result of changing a client or creating a token in the corner of Settings instead of moving the page. ([#362](https://github.com/jameswyse/fleetfrog/pull/362))
- Make your prompts easier to find in a session: each one has a tinted heading. ([#358](https://github.com/jameswyse/fleetfrog/pull/358))
- The Library list shows a result only when it's about the item's latest version, so it matches what you see when you open the item. ([#368](https://github.com/jameswyse/fleetfrog/pull/368))
- Show how many open pull requests the hub knows about in Settings › GitHub, with a link to them. ([#334](https://github.com/jameswyse/fleetfrog/pull/334))
- All the text in the dashboard now grows when you enlarge it, and every page, menu and dialog fits the screen at 200%, on phones and computers. ([#367](https://github.com/jameswyse/fleetfrog/pull/367))
- Name the root disk Root in a machine's disks, and show where each disk is mounted. ([#356](https://github.com/jameswyse/fleetfrog/pull/356))

## 1.1.0

### Minor Changes

- See which Boat.dev sandboxes are still awake in Fleet, and what they've cost this month. An admin connects Boat in **Settings › Boat** with a key that can only read sandboxes. ([#315](https://github.com/jameswyse/fleetfrog/pull/315))
- Back up to a bucket every day. Choose one on any S3-compatible storage in **Settings › Backups**, and see when the last backup finished, how big it was and why one failed. ([#304](https://github.com/jameswyse/fleetfrog/pull/304))
- See how a fetch, pull, clone or other action ended, even after you leave the page you started it from. ([#302](https://github.com/jameswyse/fleetfrog/pull/302))
- A machine's page lists every disk and ZFS pool it has, and a pool shows its usable space instead of one dataset. Fleet adds a machine's disks together. To show the fullest disk or a particular one, change **Disk use** in the machine's settings. A disk that is nearly full is named, even when the machine has plenty of space elsewhere. In the output of `machines`, `usage.disks` replaces `usage.disk`. ([#268](https://github.com/jameswyse/fleetfrog/pull/268))
- Tell admins at the top of every page when the last backup to a bucket failed. ([#308](https://github.com/jameswyse/fleetfrog/pull/308))
- Searching sessions is much faster with a large history, usually under two seconds. When a search would take longer, it shows what it has found and how far back it looked, and **Search older sessions** carries on. For agents, `history-sessions` and `history-search` return `searchedTo` when that happens. The first start after this update can take several minutes if you have a large history, while the hub rebuilds its search index. ([#282](https://github.com/jameswyse/fleetfrog/pull/282))
- A record's or Library item's link to its session now opens at the moment an agent saved it. On a phone, the audit log names the filters in use while they're hidden, and a machine's repos show their full paths. Setting up backups shows which time zone the hour is in. Pressing Show more for the last time in a session or a long output keeps keyboard focus there. ([#312](https://github.com/jameswyse/fleetfrog/pull/312))
- See open pull requests in Repos even when no machine has the branch or every machine is asleep. An admin connects GitHub in **Settings › GitHub** with a token that can only read pull requests. ([#311](https://github.com/jameswyse/fleetfrog/pull/311))
- Add a new version to a Library item yourself with **Add version** on the item's page. Links to the item then open your new version. ([#279](https://github.com/jameswyse/fleetfrog/pull/279))
- See new versions, agent updates, nearly full disks and offline servers from the status at the top of every page. ([#302](https://github.com/jameswyse/fleetfrog/pull/302))
- Choose what FleetFrog does with each machine. Turn off **Repositories** or **Agent sessions** in a machine's settings, and the machine leaves the pages, columns and lists for that feature. Its collected sessions and saved folders stay. You can also give a machine a purpose, such as Server or Storage. When you add a machine, its purpose turns the features on or off for you. ([#272](https://github.com/jameswyse/fleetfrog/pull/272))
- Add links to a machine, such as its page in Beszel or Proxmox, its router or a runbook. Add them under **Links** in the machine's settings, and open them from the top of its page. Agents see them too. ([#305](https://github.com/jameswyse/fleetfrog/pull/305))
- You can add a problem without a workaround, and agents can report one before they've found a way past it. In Projects, **Filter** now finds projects with open problems. The filter that was called **Problems** is now **Repo problems**, because it finds repositories that need attention. Update `fleetfrog-cli` along with the hub, because the earlier version can't read a project that has a problem without a workaround. ([#279](https://github.com/jameswyse/fleetfrog/pull/279))
- Find and read your OpenCode sessions, and count them in Usage, as with your other agents. ([#325](https://github.com/jameswyse/fleetfrog/pull/325))
- Find and read your Pi Coding Agent sessions, and count them in Usage, as with your other agents. ([#319](https://github.com/jameswyse/fleetfrog/pull/319))
- Conversation and Timeline show which tool calls failed, were denied, were cancelled or timed out, and where the agent compacted the conversation. A compaction's summary no longer counts as one of your prompts. Agents send this for existing sessions too, in the background after they update. ([#299](https://github.com/jameswyse/fleetfrog/pull/299))
- **Sessions** lists the sessions that were active most recently first, so a long conversation you used today is under Today. The date filter finds every session that was under way on the dates you choose. **View** can order the list by when sessions started, show the sessions agents started as rows of their own, and add columns for how long each session lasted and how long the agent worked. ([#296](https://github.com/jameswyse/fleetfrog/pull/296))
- When a machine sends a session again, you can keep reading the earlier version until the new one has fully arrived, and links to a message still open it if it has moved. The summary Claude Code writes when it compacts a conversation no longer counts as a prompt. ([#316](https://github.com/jameswyse/fleetfrog/pull/316))
- When T3 Code has copied a conversation, the Timeline tab and `history-timeline` show what each prompt used across every copy, and the total matches Usage. ([#280](https://github.com/jameswyse/fleetfrog/pull/280))

### Patch Changes

- Going back to Repos from Archived keeps your search and filter. ([#281](https://github.com/jameswyse/fleetfrog/pull/281))
- On a phone, open filters no longer push the audit log's entries off the screen. ([#281](https://github.com/jameswyse/fleetfrog/pull/281))
- **Show older** in the audit log keeps your place instead of jumping back to the newest entries. ([#281](https://github.com/jameswyse/fleetfrog/pull/281))
- Reorder the main menu to Fleet, Projects, Repos, Library, Sessions, Usage and Settings. A project's tabs are now Overview, Records, Problems, Library, Resources, Repos, Sessions and Usage. ([#271](https://github.com/jameswyse/fleetfrog/pull/271))
- **Settings › Sessions** shows the dates of collected sessions on phones too. ([#281](https://github.com/jameswyse/fleetfrog/pull/281))
- Compact rows in the Library show a tick next to items with a confirmed result. ([#301](https://github.com/jameswyse/fleetfrog/pull/301))
- Update every agent with the button at the top of Fleet. ([#302](https://github.com/jameswyse/fleetfrog/pull/302))
- A deleted version in Trash opens that version, so you can check it before you restore it. ([#279](https://github.com/jameswyse/fleetfrog/pull/279))
- Repos and the `repos` tool no longer call a copy clean when a detached HEAD holds commits that no branch, tag or remote has. They count as commits to push. Machines report them once their agent updates. ([#291](https://github.com/jameswyse/fleetfrog/pull/291))
- Show how full each disk is on a machine's page, how much it changed in the last week and when it would fill, instead of a chart of disk use. The hub starts recording each disk when you update it, so the forecast needs four days to appear. ([#294](https://github.com/jameswyse/fleetfrog/pull/294))
- Link to the rewritten documentation from the dashboard and the hub's messages. ([#269](https://github.com/jameswyse/fleetfrog/pull/269))
- The counts in the Fleet and Projects filters follow the group and search you've chosen. ([#281](https://github.com/jameswyse/fleetfrog/pull/281))
- The first sessions from a new machine appear within a few seconds instead of up to 30. The empty Sessions page explains whose sessions it shows. Opening Repos or a settings page moves keyboard focus to it. ([#327](https://github.com/jameswyse/fleetfrog/pull/327))
- Choosing another machine in the Fleet sidebar keeps the chart and time range you picked, and a machine without Repos opens on its Overview. ([#281](https://github.com/jameswyse/fleetfrog/pull/281))
- The hub no longer sends the archive or the repos trash to the dashboards of people who aren't admins. They no longer see repos that are only in the archive in the Audit log's **Repository** filter. ([#295](https://github.com/jameswyse/fleetfrog/pull/295))
- After you close a panel in Repos, Sessions or the audit log, the browser's Back button no longer opens it again. ([#281](https://github.com/jameswyse/fleetfrog/pull/281))
- On a phone, the Library's list shows an item's result, and moving through a page's tabs with the keyboard keeps the selected tab in view. ([#279](https://github.com/jameswyse/fleetfrog/pull/279))
- When you open an item from a project's Library, Previous and Next step through what you searched and filtered, and going back keeps the search. The tab also shows how many items the project has. ([#279](https://github.com/jameswyse/fleetfrog/pull/279))
- Going back from a session to a project's **Sessions** tab keeps your search and filters. ([#301](https://github.com/jameswyse/fleetfrog/pull/301))
- Give each provider its own colour in icons, charts and plan limits, and widen the bars in short Usage charts. ([#294](https://github.com/jameswyse/fleetfrog/pull/294))
- Items in the Library with several files show how many they have, except websites, and a document or task list with several files looks like a stack of pages. A gallery's card also shows its version. ([#273](https://github.com/jameswyse/fleetfrog/pull/273))
- Searching sessions in the dashboard is quicker, most of all on a small server, because the hub no longer repeats the search to count what it found. A search for a common word with a project and an agent filter no longer runs out of time. ([#309](https://github.com/jameswyse/fleetfrog/pull/309))
- A Raspberry Pi shows its model, picture and processor instead of "Unknown". Other ARM boards show their model and processor too. ([#268](https://github.com/jameswyse/fleetfrog/pull/268))
- Stashes no longer count towards **Has changes** in Repos. ([#281](https://github.com/jameswyse/fleetfrog/pull/281))
- The summary of every machine beside Repos now opens on phones and other narrow screens, from **Summary** above the grid. ([#281](https://github.com/jameswyse/fleetfrog/pull/281))
- The Repos toolbar no longer flashes its wide layout while the page loads on a phone. ([#301](https://github.com/jameswyse/fleetfrog/pull/301))
- Search inside an open session, and step through every place the text appears. The count now includes each place, not each message. A search result opened in a new tab, or reloaded, keeps the matching words highlighted, and so does a link an agent gives you to something it found. A session's own page shows its whole title. ([#284](https://github.com/jameswyse/fleetfrog/pull/284))
- Records, problems and Library versions link to the session that saved them more often. When an agent saves from a script and hides the reply, FleetFrog now finds the session by the text it wrote. Things saved before this update get their links too. When FleetFrog can't tell which session saved a Library item, the item now says so. ([#275](https://github.com/jameswyse/fleetfrog/pull/275))
- **Show more** in Sessions, the Library and the Repos summary moves keyboard focus to the first new row when nothing is left to show, instead of losing it. ([#301](https://github.com/jameswyse/fleetfrog/pull/301))
- Show which cell of the Repos grid has keyboard focus, sort Usage by its extra columns on a phone, and dim the sessions an earlier search found until the next one answers. ([#323](https://github.com/jameswyse/fleetfrog/pull/323))
- Closing a repo you opened from the Repos summary returns keyboard focus to the row you opened. ([#301](https://github.com/jameswyse/fleetfrog/pull/301))
- Turning on Tailscale sign-in links your Tailscale login to the account you're using, and shows you the login first. Signing in through Tailscale no longer joins an account that's linked to a sign-in provider. It says to sign in the way you did before. People who already sign in through Tailscale see no change. ([#300](https://github.com/jameswyse/fleetfrog/pull/300))
- Settings says when OpenID Connect is set up but turned off. ([#292](https://github.com/jameswyse/fleetfrog/pull/292))
- Choose any dates in Usage's **Time range**. A range longer than about four months is charted by month. ([#284](https://github.com/jameswyse/fleetfrog/pull/284))
- On a phone, Usage's table shows the extra columns under each row, so nothing covers the numbers. ([#284](https://github.com/jameswyse/fleetfrog/pull/284))
- In Usage, a session that cost more over its whole life than in the chosen dates shows both amounts. `history-usage` returns the whole cost as `wholeCost`. ([#284](https://github.com/jameswyse/fleetfrog/pull/284))
- DeepSeek and Grok Build sessions that T3 Code started now sit beneath the session that started them, with a title from their task. Conversation shows the task without **Show more**. ([#290](https://github.com/jameswyse/fleetfrog/pull/290))

## 1.0.0

### Major Changes

- FleetFrog 1.0 starts with a new PostgreSQL database, so a 0.x installation can't be upgraded. Install it with the [hosting guide](https://github.com/jameswyse/fleetfrog/blob/main/docs/hosting.md), then pair each machine again with the command from **Fleet › Add machine**. Keep the old hub's data until you're happy with the new one. If your old container follows the `latest` tag, pin it first, because it can't start on 1.0. ([#51](https://github.com/jameswyse/fleetfrog/pull/51))

### Minor Changes

- The audit log in Settings replaces Activity. It records repo actions and changes to projects, machines, clients, accounts and settings for a year. ([#51](https://github.com/jameswyse/fleetfrog/pull/51))
- **Fleet** is now the first page. It shows which machines are online and how busy and full they are. Each machine has a page of its own with its hardware, charts, repos, cost and settings. You can group machines and choose their icons. ([#51](https://github.com/jameswyse/fleetfrog/pull/51))
- Keep the files your agents finish, such as reports, images and 3D models, in the Library. It keeps every version, links each item to its project and session, and holds deleted items for 30 days. ([#51](https://github.com/jameswyse/fleetfrog/pull/51))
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
- Expect T3 Code's database schema at migration 98. ([#45](https://github.com/jameswyse/fleetfrog/pull/45))

## 0.11.2

### Patch Changes

- Run on Node.js 26.13.0 and refresh runtime dependencies and build tooling. ([#39](https://github.com/jameswyse/fleetfrog/pull/39))

## 0.11.1

### Patch Changes

- 0f19658: Show the hub's version at the bottom of the account and Preferences menus, linking to its release notes.

## 0.11.0

### Minor Changes

- fff1d3b: Show a repository's working trees on a machine as one outline: each worktree sits under its clone with its branch, changes and T3 Code thread, and opening one shows its actions, upstream, pull request, last commit, folder and changed files in one sectioned card, which closes again with a second click. Merged worktrees gather in a Finished group with a Clean up action that removes them and their branches together, and a Switch branch menu replaces the per-branch buttons. T3 Code threads move to their own tab as cards like T3 Code's sidebar, and repository details move to an About tab.

### Patch Changes

- 997349c: Show a checkout's finished action in the Projects side panel only for five minutes, so an old result no longer sits beside its current state. Older results stay in Activity.
- 02d7009: Explain how to bring stashed changes back wherever FleetFrog stashes them: which branch to check out where, how to find FleetFrog's stash, and the `git stash pop --index` command that restores it. The Stashes list it pointed to before can only drop stashes.
- 2032ee2: Stop flagging a branch whose upstream was deleted once it has merged, in the grid and the Out of sync filter. The grid now marks a deleted upstream with no merge in amber rather than red, and flags a Git operation in progress.
- 855509c: Close only the open menu when you press Escape in the Projects side panel, so a second Escape closes the panel.
- c7033e5: Expect T3 Code's database schema at migration 69.

## 0.10.3

No changes in this release.

## 0.10.2

No changes in this release.

## 0.10.1

### Patch Changes

- 25ee5df: Refresh runtime dependencies, build tooling and the Rust toolchain.
- 25ee5df: Submit the sign-in and password change forms by POST, so a password can't end up in the address bar if the page hasn't finished loading.

## 0.10.0

### Minor Changes

- ce758cf: Add a Cleanup settings page listing branches that Tidy branches never offers to delete. It starts with master, main, develop, dev, staging, uat, pre-prod and prod.

### Patch Changes

- b73536a: Expect T3 Code's database schema at migration 62.

## 0.9.0

### Minor Changes

- 91e0ee6: Show when a newer T3 Code release is available on each machine, and update T3 Code from the dashboard, including its desktop app.

### Patch Changes

- 2242b40: Expect T3 Code's database schema at migration 61.
- bdb3d04: Show when agents have an update available: an amber dot on the Settings tab, and an icon next to Fleet and each outdated machine in the Settings sidebar.

## 0.8.1

No changes in this release.

## 0.8.0

### Minor Changes

- 2ddf973: Show the disk space macOS can purge as a lighter part of each disk bar, and count it as free, as Finder does.

## 0.7.0

### Patch Changes

- 11bf0a8: Refresh runtime dependencies, build tooling, Node.js and the Rust toolchain.
- b7f6985: Expect T3 Code's database schema at migration 60. Machines on the same T3 Code schema now share one notice, and a schema mismatch shows as a neutral notice instead of a red warning, because FleetFrog usually still reads it correctly.

## 0.6.1

### Patch Changes

- 8dc54a0: Expect T3 Code's database schema at migration 58, so machines on the current T3 Code no longer show a newer-schema warning.
- 57cb148: Refresh runtime dependencies and build tooling, including fixes for vulnerable development dependencies.

## 0.6.0

### Minor Changes

- 2b0e49a: Pin repositories to the top of the Projects page, sort by name, recent commits or what needs attention, and group repositories into named groups or by owner, with fetch, pull, clone and rescan for a whole group.
- 597b8a7: Discard a checkout's uncommitted changes from its More menu, and choose to discard rather than stash changes when switching branches or removing a worktree. Discarded changes go to Cleanup → Trash, where they can be restored until the Trash is emptied. Discarding needs the cleanup tier. Group actions no longer offer Rescan.
- 3c18a69: Drag repositories onto Pinned, a group or back to their own section, and drag groups to reorder them. Choose a different folder for any repository when cloning a group. Pins, groups and other Projects layout changes now stay in step across tabs and devices instead of overwriting each other.

## 0.5.3

### Patch Changes

- 2a14fb2: Explain a failed sign-in through the provider in the dashboard's own words, and show nothing for any other text a link puts in the address. The hub's log keeps the details.
- 1632469: Send people home after sign-in when the redirect would leave the site through a path such as /.//evil.example.

## 0.5.2

### Patch Changes

- a9f6533: Fix the side panel's list of changed files, whose change badges stretched across the panel and hid the file names.

## 0.5.1

### Patch Changes

- 123eada: Show repository owners unblurred when blurring emails and usernames is on.
- 123eada: Rename the "T3 Code at work" section in the Projects overview to "T3 Code Status".

## 0.5.0

### Minor Changes

- d5c5bb8: Profile is now Profile & Settings, where you can choose a light, dark or system theme and blur email addresses and usernames from services such as GitHub while sharing your screen. Pointing at a blurred detail shows it. The hub saves these for each user, and one set for everyone while sign-in is off, so they follow you to other browsers. The account menu also offers the theme, and with sign-in off the settings are under Appearance.

## 0.4.0

### Minor Changes

- 5c76c49: Add Tailscale as a way of signing in, with a one-click Continue button on the sign-in page and a switch under Settings › Authentication.

### Patch Changes

- 680bf44: Show a lost hub connection in the top bar's status, with a short-lived bubble saying how old the page is, in place of the banner that pushed the page down. The account menu no longer disappears while the hub is unreachable.

## 0.3.1

### Patch Changes

- e61d702: Open Projects after signing in, rather than the page you signed out from.

## 0.3.0

### Minor Changes

- 85dd92d: Give each way of signing in its own switch, move OpenID Connect to its own settings page, and show the provider icon on the sign-in button.

## 0.2.0

### Minor Changes

- 45cdda0: Add sign-in provider settings, with a test sign-in that turns the provider on.
- e0311c6: Show who started each action and made each change in Activity.
- 25bb9d5: Add a sign-in page, a profile page with pictures and passwords, and Users and Authentication settings for admins.

## 0.1.1

### Patch Changes

- e26d3b3: Show which machines run an older agent than the hub in Settings › Fleet, and update them to the hub's version from there or from a machine's page.
- 2b33ebe: Offer to update an agent only when its machine's owner allows updates, and list agent updates among what each machine allows.

## 0.1.0

### Minor Changes

- 9c9a6fe: Show where T3 Code's agents are working: in grid cells, a "T3 Code at work" list in the Fleet panel and a T3 Code section for each checkout. Pull, switching branch, stashing, archiving, trashing and removing a worktree warn or ask first while an agent works there, and say when a T3 Code project opens a folder that's about to move. Worktrees name the T3 Code thread they were made for, and repositories shown under a T3 Code name show their host and path beneath it in the grid.
- 17c1b9f: Read T3 Code on each machine: show its project names and icons for repositories, and add Settings › Integrations › T3 Code with switches, what each machine's agent found, and a warning when T3 Code's database schema differs from the one FleetFrog was built for.
- 8041d44: Show T3 Code's version, whether its server is running and its coding agents' versions, updates and sign-in state for each machine, and line up the grid's project and host icons and names.

### Patch Changes

- 8dd4e47: Move Fetch all, Pull all and Rescan all into a Fleet actions menu, and stretch the Projects grid to fill the page up to 1800px.
- 61b4809: List Integrations above Fleet in the Settings menu.
- acd06d0: Stop the Pair a machine page saying a machine is paired when it's opened directly.
- ef7bba6: Show the command that installs the agent on the Pair a machine page.
- 56b2e34: Show T3 Code's icon beside it in Settings.
- 7ba6045: Centre repository icons in the Projects grid, with or without a T3 Code name.
- 43119c2: Show when a machine runs the Rust agent in its system details.
