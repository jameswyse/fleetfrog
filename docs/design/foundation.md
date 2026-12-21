# V1 foundation review and plan

Reviewed on 21/12/2026 at commit `a1e2c90`. The hub's original core is sound, idiomatic Effect. Services are `Context.Service` with static layers, config goes through `Config`, Schema decodes every boundary, and hub production code has no `throw`, `process.env`, casts or non-null assertions. What v1 added on top works and is well tested, but isn't yet in a form to build the [vision](vision.md) on: Projects on Alchemy Domain, the client API behind the CLI and MCP server, and a dashboard that is part React and part Effect UI.

This document records the findings, the decisions made the same day, the conventions the fixes establish and the workstreams that make them.

## Decisions

1. Remodel the project events now. Existing project logs aren't migrated, so a v1 trial installation resets its projects.
2. The client API is Effect RPC over HTTP.
3. The runner may write one hub-owned table of projects. A bake-off settles the design first, because it changes the boundary [v1.md](v1.md#one-database) set between the runner and the hub's schema.
4. "Project" means only a project an owner creates. The fleet inventory's unit is a repository, with no project concept of its own. The repository grid stays.
5. FleetFrog has no T3 Code integration. A repository no longer links to a T3 project, and discovery, thread indicators, busy-checkout warnings, the version reading and updates all go. The rule was that a feature must work through an interface T3 Code supports or be removed, and none of them could. T3 Code now updates itself, so FleetFrog doesn't manage its updates either.
6. Remove React. The whole dashboard is Effect UI.
7. Projects is always on. `FLEETFROG_PROJECTS` only selects the store: `cluster` by default, or `memory` for tests, development and the demo. Projects still need a signed-in owner.
8. Deleting a project erases its names, folder paths and account IDs from the Domain log.
9. Fleet becomes a top-level section with a layout like Projects, after the foundation work. Until then the fleet pages stay under Settings.
10. V1 keeps no compatibility with version 0. It doesn't support SQLite, older agents, older clients or 0.x data. The hub, agent and dashboard ship and update together.

James made decisions 1 to 6, 9 and 10. Decisions 7 and 8 are planning defaults that he can change.

## Findings

The findings describe `v1` as it was reviewed, and their links point to the code at commit `139fee5`. The workstreams below have since changed or removed some of it.

### 1. Project events are snapshots, not facts

The [model](https://github.com/jameswyse/fleetfrog/blob/a1e2c90/apps/hub/src/projects/model.ts) has one `EditProject` command wrapping a nine-way union, one `ProjectChanged` event carrying the whole project and one `EditConflict` rejection with no fields. The [store](https://github.com/jameswyse/fleetfrog/blob/a1e2c90/apps/hub/src/projects/store.ts) folds `EditConflict` and `CommandIdReused` into the same conflict. Domain's modelling guide lists all three as smells.

The log can't answer what [v1.md](v1.md#what-belongs-in-domain) says Domain is for: what the owner asked to change and why an edit was refused. Every change to the project's shape becomes a change to an existing event, which has already needed a decoding default. Event schemas are expensive to change once installations hold data, so this comes first.

Related gaps in the same model: a rule about view lag, `awaitingFirstPath`, sits in the store outside `decide`. The stories never assert a rejection. No `Verify` invariants exist. The model shares a folder with hosting, routes and clients instead of following Domain's layout of one kind-suffixed file per block.

### 2. The hub has no transactional view of which projects exist

Nothing connects Domain to the hub's tables, so the hub compensates by hand. Deleting a project and removing its appearance are separate steps in the [routes](https://github.com/jameswyse/fleetfrog/blob/139fee5b199914b918a37258dba82b714c1b345b/apps/hub/src/projects/routes.ts). Setting an appearance checks the project before its transaction, again after it, then undoes itself in the [directory](https://github.com/jameswyse/fleetfrog/blob/139fee5b199914b918a37258dba82b714c1b345b/apps/hub/src/projects/directory.ts). Saving a grant makes one runner round trip per newly selected project in [clientGrants.ts](https://github.com/jameswyse/fleetfrog/blob/139fee5b199914b918a37258dba82b714c1b345b/apps/hub/src/projects/clientGrants.ts). The store's `forHistory` rereads every aggregate because it can't trust its own view, and treats an empty list as unavailable.

A Domain projection into one hub-owned table of owner, project ID and revision turns those checks into joins inside the transaction that already locks the grant.

### 3. The client API is hand-written in a third style

The dashboard and agent use Effect RPC with authentication middleware and typed errors. Sign-in uses raw routes. V1 added `/rpc/*` as a third style: a null body means "read", history reads and writes share one endpoint through a union, grant requests are told apart with `"list" in change`, every failure is one error with four reasons and an empty body, and business functions take the raw `HttpServerRequest`. The client in [projects.ts](https://github.com/jameswyse/fleetfrog/blob/139fee5b199914b918a37258dba82b714c1b345b/packages/protocol/src/projects.ts) is raw `fetch` with hand-rolled trace propagation.

The vision's "same operations under the same permissions" needs one schema-first definition, a middleware that provides the caller and clients derived from it.

### 4. Storage failures are defects, and new code fails silently

Hub production code has 87 `orDie` calls, and store signatures such as [machineStore.ts](https://github.com/jameswyse/fleetfrog/blob/139fee5b199914b918a37258dba82b714c1b345b/apps/hub/src/machines/machineStore.ts) hide the failure. Other code then recovers from those defects: [rpcErrors.ts](https://github.com/jameswyse/fleetfrog/blob/139fee5b199914b918a37258dba82b714c1b345b/apps/hub/src/persistence/rpcErrors.ts) catches them to redact the message, [watchDatabase.ts](https://github.com/jameswyse/fleetfrog/blob/139fee5b199914b918a37258dba82b714c1b345b/apps/hub/src/persistence/watchDatabase.ts) turns them back into failures to retry, and the project routes and [history ingest](https://github.com/jameswyse/fleetfrog/blob/139fee5b199914b918a37258dba82b714c1b345b/apps/hub/src/history/ingest.ts) convert any defect to "Unavailable".

An unavailable database is an expected failure, and [v1.md](v1.md#what-belongs-in-domain) asks for those to stay typed. Separately, `src/projects` and `src/history` contain no log statements, so a bug in history ingest becomes "Unavailable" on every retry with nothing written anywhere.

### 5. Smaller Effect problems

- The [CLI](https://github.com/jameswyse/fleetfrog/blob/139fee5b199914b918a37258dba82b714c1b345b/apps/hub/src/projects/cli.ts) is both a library and an executable and switches on `import.meta.main` eleven times. Its errors are plain objects. The CLI and MCP server sit in hub source and aren't built or shipped.
- Projects was a service that could be absent, with dynamic imports, a branch for a missing store and a build-time flag.
- Each open Projects tab polls every two seconds. Each poll authorises twice, round-trips to the runner and rebuilds the fleet from full-table reads, because `FleetFeed.current` isn't cached.
- History ingest puts a string in the error channel.
- Startup validation goes through `Effect.die` in [database.ts](https://github.com/jameswyse/fleetfrog/blob/139fee5b199914b918a37258dba82b714c1b345b/apps/hub/src/persistence/database.ts) and [authSettingsStore.ts](https://github.com/jameswyse/fleetfrog/blob/139fee5b199914b918a37258dba82b714c1b345b/apps/hub/src/auth/authSettingsStore.ts).
- The [tracing allowlist](https://github.com/jameswyse/fleetfrog/blob/139fee5b199914b918a37258dba82b714c1b345b/apps/hub/src/hubTracing.ts) matches span names that other modules own, including Domain's internal ones.
- The web's `DashboardError` union is maintained by hand.
- `AgentSessions` keeps a `Map` beside a `SubscriptionRef` that it republishes by hand.
- One handler layer serves all 34 dashboard RPCs from more than 20 services.
- Sign-in routes each end in a blanket `Effect.orDie`.

### 6. The dashboard is two apps

React and TanStack Router own the shell, sign-in and every older page through module-level singletons in [hubConnection.ts](https://github.com/jameswyse/fleetfrog/blob/139fee5b199914b918a37258dba82b714c1b345b/apps/web/src/rpc/hubConnection.ts). Effect UI mounts as separate runtimes inside two routes. About 17,000 lines of React remain across the repository grid, settings, cleanup, activity, actions, branches and account.

In the Effect UI pages, `Projects` is one component of 1,777 lines with a 28-field model and 48 messages. `projectClient({ owner })` is built in 13 places, so no Layer can replace the client. Message names mix imperatives with the past-tense facts the Effect UI guide asks for.

### 7. Names and folders

- "Project" means two things: the older repository row in the fleet grid and the new Projects.
- `apps/hub/src/projects` holds the Domain model, the store, the routes for projects, history, grants and the directory, the CLI, the MCP server, the Alchemy stack and history's 2,425-line integration test.
- Two naming generations sit side by side. `machineStore.ts` names its main export. `model.ts`, `store.ts`, `active.ts`, `manage.ts` and `read.ts` don't. Test support is named three ways.
- The protocol package's root `projects.ts` mixes schemas, an error, helpers and the HTTP client.
- The agent directory keeps its language suffix now that Rust is the only agent. Hub unit tests and the demo start Postgres through `tools/e2e/withPostgres.ts`.

### 8. Gaps in the tests

The test approach is the strongest part of the repository: 402 TypeScript tests, the hub's against real Postgres, a real HTTP server and real CLI and MCP processes. Five gaps remain.

- The Rust and TypeScript wire types are mirrored by hand with no shared fixtures. Only the local e2e suite runs both together.
- No browser test covers Projects or History, and the e2e suite doesn't run in CI.
- The history scenarios assert many behaviours per test, so a failing name doesn't say which one broke.
- Two workflows fail on `v1`. Hosting, which runs the Cluster recovery drill, has never passed, because its build step asks Docker's default driver for an export that driver doesn't support. Verify fails when seven Projects tests that start CLI and MCP processes pass their five-second limit on a four-CPU runner. Both pass on a 24-core workstation, which is why the first review reported the branch as green.
- The browser test tooling never removes the directory each run creates under `/tmp`, about 2,000 files a run. Agent threads run the suite many times a day, and on 21/12/2026 the leftovers from 136 runs used every inode on a workstation's `/tmp`.

### 9. The T3 Code integration reads private state

In the [reviewed `apps` directory](https://github.com/jameswyse/fleetfrog/tree/139fee5b199914b918a37258dba82b714c1b345b/apps), the Rust agent's T3 reader in `src/t3code/mod.rs` opens T3 Code's SQLite database, its `server-runtime.json` and its provider caches, and the protocol tracks T3's migration number to detect drift. Projects, threads, discovery and the busy-thread warning all rest on that reading. The agent also updates the desktop app through the T3 server's own WebSocket protocol.

T3 Code supports other interfaces: `t3 thread list --json`, `t3 status --json`, `t3 update`, an MCP server whose address `t3 mcp url` prints, and the descriptor at `/.well-known/t3/environment`. They don't cover what those features need. The CLI lists threads for one project at a time without a checkout path, nothing lists projects, and the MCP server needs an interactive sign-in on each machine, which an unattended agent can't do.

### 10. Compatibility with version 0

Commit `a1e2c90` kept version 0 alive beside v1. The Compose files pin the `0.11` SQLite image, the [release workflow](https://github.com/jameswyse/fleetfrog/blob/139fee5b199914b918a37258dba82b714c1b345b/.github/workflows/release.yml) leaves `latest` on that image and publishes v1 with `--latest=false`, and the pairing screen offers an install command only when a build-time release version matches. The wire types carry 48 decoding defaults in the protocol package and 9 `serde(default)` attributes in the agent, many of them for fields an older peer omits.

## Conventions these fixes establish

- **Names.** `project` means an owner-created project. The fleet inventory's unit is a `repository`.
- **Files.** A file is named after its main export, as in `machineStore.ts`. Test support is named `test<Thing>.ts`. The Domain model keeps one kind-suffixed file per block.
- **Failures.** A store keeps `SqlError` and `SchemaError` in its signature. Each edge, an RPC handler group or an HTTP route, maps them once to an error its client can act on, and logs the cause before converting it. A defect means a bug, and nothing recovers from one.
- **APIs.** An API is a schema-first RPC group. Middleware provides the caller. Handlers decode, call a service and map errors. Business functions take domain inputs, never a request.
- **Domain.** One command per intent, past-tense events that state what changed, and rejections that carry what the client needs to respond. Rules live in `decide`.
- **Dashboard.** Effect UI only, in one runtime. One component per concern. Services arrive through Layers. Messages are past-tense facts. Shared primitives wrap `effect/ui/kit`.
- **Features.** A shipped feature is unconditional. No build-time feature flags.
- **Versions.** The hub, agent and dashboard ship and update together. A wire type describes what a current peer sends, with no default for an older one. Stored data is migrated, never tolerated.
- **Integrations.** An integration with another tool uses only interfaces that tool supports. It never reads the tool's database or private files.
- **Tests.** Test through the seam a caller uses, against real Postgres. Agent wire types are checked from both languages against shared fixtures.

## Workstreams

Each workstream is one thread in its own worktree, on a branch named `foundation/<name>`, with one pull request against `v1`.

| Workstream          | Outcome                                                                                                | Findings | Starts after                                           |
| ------------------- | ------------------------------------------------------------------------------------------------------ | -------- | ------------------------------------------------------ |
| `repositories`      | The old project concept is renamed to repository across hub, protocol and agent, without its T3 link.  | 7        |                                                        |
| `storage-failures`  | Storage failures stay typed to the edge and every boundary logs. The older code's smaller problems go. | 4, 5     |                                                        |
| `domain-model`      | Projects records facts, in `packages/domain`. Projects is always on.                                   | 1, 5     |                                                        |
| `wire-fixtures`     | Rust and TypeScript check the agent wire types against shared golden messages.                         | 8        |                                                        |
| `e2e`               | The deterministic browser suite runs in CI and covers Projects and History.                            | 8        |                                                        |
| `effect-ui-app`     | An Effect UI shell, router, services and primitives that can host every page.                          | 6        |                                                        |
| `hosting-ci`        | The Hosting workflow builds the hub image and the recovery drill passes in CI.                         | 8        |                                                        |
| `verify-ci`         | Verify passes in CI, including the Projects tests that start CLI and MCP processes.                    | 8        |                                                        |
| `e2e-temp`          | A browser test run removes the fleet directory it creates under `/tmp`.                                | 8        | `e2e`                                                  |
| `no-v0`             | Nothing exists to stay compatible with version 0.                                                      | 10       | Wire types wait for `wire-fixtures` and `repositories` |
| `client-api`        | One RPC definition serves the dashboard, CLI and MCP server, with a streamed read.                     | 3, 5     | `domain-model`                                         |
| `t3-apis`           | The T3 Code integration is removed from the agent, protocol, hub and dashboard.                        | 9        | `repositories`, `wire-fixtures`                        |
| `ui-actions`        | The shared action dialogs, branch controls and run progress are Effect UI.                             | 6        | `effect-ui-app`, `repositories`                        |
| `ui-settings-fleet` | Fleet, scanning, cleanup, integration and group settings are Effect UI.                                | 6        | `effect-ui-app`, `repositories`                        |
| `ui-access`         | Authentication, users, account and preferences are Effect UI.                                          | 6        | `effect-ui-app`                                        |
| `projection`        | The hub reads which projects exist from one table in its own transactions.                             | 2        | `client-api`                                           |
| `cli-app`           | The CLI and MCP server are their own built app with typed errors.                                      | 5        | `client-api`                                           |
| `ui-projects`       | Projects is split into components, uses a client service and reads from a stream.                      | 5, 6     | `client-api`, `effect-ui-app`                          |
| `ui-repositories`   | The repository grid is Effect UI.                                                                      | 6        | `ui-actions`                                           |
| `ui-repository`     | The repository panel is Effect UI.                                                                     | 6        | `ui-actions`                                           |
| `ui-cleanup`        | Cleanup, archive, trash and activity pages are Effect UI.                                              | 6        | `ui-actions`                                           |
| `settings-patches`  | Two tabs editing scanning or cleanup settings keep both changes.                                       | 6        | `ui-settings-fleet`                                    |
| `fleet-gaps`        | The agent and hub do what the dashboard shows, so the pages drop their workarounds.                    | 6        | The `ui-*` page workstreams                            |
| `ui-flip`           | Effect UI is the only entry, React and TanStack Router are gone, and the pages are consistent.         | 6        | Every `ui-*` workstream                                |
| `organisation`      | The remaining moves and names, including `apps/agent` and history owning its tests.                    | 7, 8     | `projection`, `cli-app`                                |

A review of the whole branch follows the last merge. It repeats the original review's checks and looks for anything the workstreams missed or introduced.

The review on 22/12/2026, at `a7c2c6ca`, found the problems these workstreams fix:

| Workstream       | Outcome                                                                                                             |
| ---------------- | ------------------------------------------------------------------------------------------------------------------- |
| `agent-safety`   | Checkout and worktree actions never delete or relink a repository they didn't inspect.                              |
| `hub-fixes`      | A sign-in settings change can't lock admins out, deleting an account erases its projects, and hub errors are typed. |
| `tidy`           | Dead protocol code goes, and tests and files sit where their names say.                                             |
| `test-hardening` | Hub integration tests finish well inside their limit, and browser tests wait for what they read.                    |

### Ownership while the work runs

Workstreams run in parallel, so each owns an area and makes only compile fixes outside it.

- `repositories` owns names for the old project concept in the hub, protocol, agent and docs. In `apps/web` it makes the smallest edits that keep the React grid working, because `ui-repositories` rewrites it.
- `storage-failures` owns failure handling in the hub outside `apps/hub/src/projects`.
- `domain-model` owns `packages/domain` and the project store. It keeps the current HTTP surface working. `client-api` then owns that surface, the protocol package's API definitions and history's routes.
- Web workstreams own `apps/web`. Until `ui-flip`, React stays the default entry and new Effect UI files sit beside the React files they replace.
- A page workstream that finds a defect in a shared control under `apps/web/src/ui`, or in a shared service, reports it instead of fixing it in its page branch. One named workstream then fixes it in a small pull request of its own, so two branches never change the same shared file.
- `ui-flip` renames `features/privateProjects` to `features/projects` once the old folder is gone.
- `no-v0` owns releases, images, the Compose files and install instructions. After `wire-fixtures` merges it removes the wire types' tolerance for older peers.
- `t3-apis` removes the T3 Code integration everywhere, including its React interface and the Integrations settings section. Page workstreams convert no T3 Code content.
- Fleet's Effect UI components live in `features/fleet`, one per concern, so its later move changes only routes, navigation and the page container. `ui-projects` extracts Projects' list and panel layout for Fleet to reuse.

## After the foundation

Fleet becomes a top-level section beside Projects, with the same list and panel layout: machines in the list, one machine's status, folders, updates and removal in the panel, and pairing as the section's action. It follows the review that closes this plan.

## Outside this plan

- The install needs an isolated single-node Swarm because of how Alchemy beta.88 builds the runner. [v1.md](v1.md#single-host-deployment) records this as open.
- V1 rests on Effect 4.2, the experimental `effect/ui` and a beta Alchemy. They're pinned exactly, which manages the risk without removing it.
