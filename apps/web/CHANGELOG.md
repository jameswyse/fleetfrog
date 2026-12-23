# @fleetfrog/web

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
