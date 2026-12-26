# @fleetfrog/protocol

## 1.3.0

### Minor Changes

- Let individual MCP clients and CLI tokens change settings such as model and GitHub Actions runner prices, scanning intervals and machine groups when you allow it. ([#557](https://github.com/jameswyse/fleetfrog/pull/557))
- Sessions show the title that Codex, Claude Code, DeepSeek Harness or Pi gave them, or that you gave them there, instead of the opening request. Codex sessions you already have get their titles straight away. Others get theirs after you next use them. ([#511](https://github.com/jameswyse/fleetfrog/pull/511))

### Patch Changes

- Repos can load large fleets over slow connections without repeatedly restarting the download. ([#455](https://github.com/jameswyse/fleetfrog/pull/455))
- Find edits, commits to push, branches without an upstream and stashes across machines in Repos. ([#556](https://github.com/jameswyse/fleetfrog/pull/556))
- Compare plan limits across accounts, see when a reading is out of date and open an account for its folders and exact reset times. ([#536](https://github.com/jameswyse/fleetfrog/pull/536))
- Fleet, Library, Sessions and Usage open and reconnect faster on large fleets. They download repository counts without the details of every working copy. ([#442](https://github.com/jameswyse/fleetfrog/pull/442))
- Fleet groups Boat CI runners in one expandable row and shows Fly.io Sprite limits. Compact rows show CPU and memory capacity when usage is unavailable. Fleet now says when a connected provider returns no machines. ([#504](https://github.com/jameswyse/fleetfrog/pull/504))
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
