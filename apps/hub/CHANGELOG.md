# @fleetfrog/hub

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
