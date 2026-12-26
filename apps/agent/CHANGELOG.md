# @fleetfrog/agent

## 1.3.0

### Minor Changes

- Find and read your Antigravity command line sessions, and count them in Usage, as with your other agents. ([#443](https://github.com/jameswyse/fleetfrog/pull/443))
- A hub or agent built from source shows the commit it was built from beside its version, such as `1.2.0 (62ffe9baa)`. The `machines` tool and command give the commit too. A released version looks the same as before. ([#501](https://github.com/jameswyse/fleetfrog/pull/501))
- Keep the sessions from a folder on the machine with `fleetfrog deny sessions <folder>`. ([#495](https://github.com/jameswyse/fleetfrog/pull/495))
- Say when a repository with an `origin` remote is damaged, instead of leaving it out or showing it as empty. ([#492](https://github.com/jameswyse/fleetfrog/pull/492))
- Edits in a session show line numbers where they are known: for edits by Claude Code to one place in a file, and for the new files in a patch. Each agent reads its session logs again after it updates, to find the lines of earlier edits. ([#506](https://github.com/jameswyse/fleetfrog/pull/506))
- Measure Claude Code skill loads and added copies in Insights, including earlier sessions whose logs are still available. ([#551](https://github.com/jameswyse/fleetfrog/pull/551))
- See your Antigravity plan limits on the Limits page and with `plan-limits`, from machines that have both T3 Code and `agy`. Update `fleetfrog-cli` as well, because earlier versions can't show any plan limits once a machine reports Antigravity's. ([#512](https://github.com/jameswyse/fleetfrog/pull/512))
- A machine's new Disk tab shows what fills its disk, from working copies and their build output to agent sessions, containers and package caches. It also lists the largest working copies and those unchanged for a month. ([#410](https://github.com/jameswyse/fleetfrog/pull/410))
- Ask an agent connected to FleetFrog, or `fleetfrog-cli machines --machine <id>`, which coding agents a computer has installed and their versions. Update the hub first, then the FleetFrog agent on that computer. ([#521](https://github.com/jameswyse/fleetfrog/pull/521))
- Connect your Tailscale network in **Settings › Tailscale**, and FleetFrog warns admins 14 days before a machine's key expires and it drops off the network. A machine's page shows its Tailscale address, name and version, and whether an update is available. The settings page also lists the Linux and macOS devices that aren't in FleetFrog, to add or ignore. FleetFrog only reads the network, and finds a machine once its agent is updated. ([#394](https://github.com/jameswyse/fleetfrog/pull/394))
- Find and read your Kimi Code sessions, and count them in Usage, as with your other agents. ([#403](https://github.com/jameswyse/fleetfrog/pull/403))
- Sessions from T3 Code take their thread's title and have an **Open in T3 Code** button. A machine's page shows its T3 Code version. ([#371](https://github.com/jameswyse/fleetfrog/pull/371))
- Sessions show the title that Codex, Claude Code, DeepSeek Harness or Pi gave them, or that you gave them there, instead of the opening request. Codex sessions you already have get their titles straight away. Others get theirs after you next use them. ([#511](https://github.com/jameswyse/fleetfrog/pull/511))
- Search and read your ZCode sessions and see their token use and estimated cost in Usage. ([#459](https://github.com/jameswyse/fleetfrog/pull/459))

### Patch Changes

- When the agent stops a Git command that takes too long, it also stops the processes that command started. ([#434](https://github.com/jameswyse/fleetfrog/pull/434))
- The agent uses about half as much processor time on an idle Mac, because it asks macOS for the disk's space directly instead of starting another program every minute. ([#424](https://github.com/jameswyse/fleetfrog/pull/424))
- Use much less memory in an agent built from source on Linux, on a machine with thousands of sessions. ([#490](https://github.com/jameswyse/fleetfrog/pull/490))
- Stop before using the pairing code if the installer download fails or the Linux user has no systemd session. ([#396](https://github.com/jameswyse/fleetfrog/pull/396))
- Give way to your desktop apps and other background services when a Linux machine with systemd 252 or later is busy. Run `fleetfrog service install` again to apply this to an agent you've already installed. ([#491](https://github.com/jameswyse/fleetfrog/pull/491))
- A network drive that stops answering no longer freezes the agent. The machine stays connected and its other repositories keep updating, while those on the drive keep their last known state until it answers again. ([#431](https://github.com/jameswyse/fleetfrog/pull/431))
- Run fewer Git commands for repositories with stashes or detached worktrees that haven't changed. ([#489](https://github.com/jameswyse/fleetfrog/pull/489))
- The agent uses less processor time while nobody has FleetFrog open. It looks for new session text every minute instead of every 15 seconds. ([#437](https://github.com/jameswyse/fleetfrog/pull/437))
- Keep the current agent if the download cannot read the saved pairing or policy, or confirm its version with the hub. ([#461](https://github.com/jameswyse/fleetfrog/pull/461))
- Empty the trash again to finish deleting an item if the agent stopped after removing its files. ([#463](https://github.com/jameswyse/fleetfrog/pull/463))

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
