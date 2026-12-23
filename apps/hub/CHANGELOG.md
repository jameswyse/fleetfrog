# @fleetfrog/hub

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
