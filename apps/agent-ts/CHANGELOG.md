# @fleetfrog/agent-ts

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
- 15fa54a: Run on Node.js 26.12.0 and build with pnpm 12.13.0.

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

- db83ce2: The same Git hardening, worktree move checks, output redaction and output caps as the Rust agent.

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

- 17c1b9f: Read T3 Code on each machine: show its project names and icons for repositories, and add Settings › Integrations › T3 Code with switches, what each machine's agent found, and a warning when T3 Code's database schema differs from the one FleetFrog was built for.
- 8041d44: Show T3 Code's version, whether its server is running and its coding agents' versions, updates and sign-in state for each machine, and line up the grid's project and host icons and names.

### Patch Changes

- a395c22: Keep the agent running when the hub restarts while the agent is reconnecting.
- 1acd887: Wait for the agent's first scan after it starts, instead of saying a checkout doesn't exist.
