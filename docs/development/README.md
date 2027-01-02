# Work on FleetFrog

- [Architecture](architecture.md): the parts, where data lives and the conventions the code follows
- [Sessions](sessions.md): how sessions are collected, titled and matched
- [Session formats](session-formats.md): what DeepSeek Harness, Grok Build, Pi, OpenCode, Kimi Code, Antigravity and ZCode write to disk
- [Usage](usage.md): how tokens, costs and plan limits are worked out
- [Run the mobile apps](mobile.md)
- [End-to-end tests](end-to-end-tests.md)
- [Measure the agent](performance.md)
- [Trace the hub](tracing.md)
- [Effect and Alchemy examples](effect-and-alchemy.md)
- [Release a version](releasing.md)

Each app has its own README: the [dashboard](../../apps/web/README.md), the [agent](../../apps/agent/README.md) and the [website](../../apps/site/README.md).

## Set up

Install:

- Git and Docker
- [pnpm](https://pnpm.io/installation) 12.30.1, as its standalone build and not through Corepack
- a C compiler and linker, such as `build-essential` on Debian and Ubuntu
- on a Mac, the Xcode Command Line Tools, which include the C and Swift compilers

Then run `pnpm install` at the repository root. It downloads the Node and Rust versions the repository pins. Use `pnpm exec node` to run scripts. If that shows an older version after an upgrade, run `pnpm install --force` once.

If dependencies change after you switch branches or pull, run `pnpm install` again. Commands such as `pnpm exec` stop when dependencies are out of date.

## Run it with sample data

```sh
pnpm dev:demo
```

This starts the hub, the dashboard and the website, with a temporary database and made-up machines. Open the dashboard address that Vite prints. `pnpm demo` starts only the hub and a built dashboard, on one port.

Anyone who can open the demo is signed in, so keep it on your own computer.

The sample machines are in [`demoFleetData.ts`](../../apps/hub/src/demo/demoFleetData.ts), with the projects and sessions in files beside it.

## Run it with your own machines

1. Create an empty PostgreSQL 18 database. In `psql`, as its administrator:

   ```sql
   CREATE ROLE fleetfrog LOGIN;
   \password fleetfrog
   CREATE DATABASE fleetfrog OWNER fleetfrog;
   ```

2. Set `FLEETFROG_DATABASE_URL` to `postgresql://fleetfrog@localhost:5432/fleetfrog` and `FLEETFROG_DATABASE_PASSWORD` to the password.

3. Start the hub, the dashboard and the website:

   ```sh
   pnpm dev
   ```

4. Open the dashboard address that Vite prints, normally `http://localhost:5173`, and enter the set-up code from the hub's output.

The hub listens only on your own computer. To pair another machine, replace `hub.local` with a name the other machine can reach and run `FLEETFROG_HOST=0.0.0.0 FLEETFROG_AGENT_URL=wss://hub.local:7421 pnpm dev`. It keeps its certificate in `./data/v1`.

### Pair an agent

Build the agent, then pair it with the dashboard's address and approve it in your browser. Over SSH, create a pairing code in **Fleet › Add machine** and use the word that starts with `ffp1_` instead of the address.

```sh
pnpm build --filter=@fleetfrog/agent
export FLEETFROG_INSTANCE=dev
apps/agent/dist/fleetfrog agent pair http://localhost:5173
apps/agent/dist/fleetfrog agent run
```

`FLEETFROG_INSTANCE=dev` keeps this agent's pairing, permissions and logs apart from an installed one. Both still act on your real repos and share the trash. For repos you can throw away, use `pnpm test:e2e:serve`.

## Check your changes

The pre-commit hook checks the formatting and lint of the files you staged and typechecks everything. CI fails on whatever it would have caught, so commit without `--no-verify`. Before you push, also run the tests your change reaches:

| You changed                                              | Run                                                                                                                                                           |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Code in the hub, the dashboard, the website or a package | The test files that cover it, such as `pnpm --filter @fleetfrog/hub test:unit src/client/mcpServer.test.ts`                                                   |
| A screen in the dashboard                                | Its [browser test](end-to-end-tests.md) files, such as `pnpm test:e2e tests/e2e/library.e2e.ts`                                                               |
| A request, one of its fields or an MCP tool              | `pnpm --filter @fleetfrog/protocol test:unit` and `pnpm --filter @fleetfrog/hub test:unit src/client/mcpServer.test.ts`, which check lists that name each one |
| The agent, the CLI or MCP                                | `pnpm test:unit --filter=@fleetfrog/agent --filter=@fleetfrog/client-tests`                                                                                   |
| The mobile apps                                          | The builds and tests in [Run the mobile apps](mobile.md)                                                                                                      |

CI runs the full suites on each pull request, and nothing merges until they pass, so leave the rest to it. `pnpm verify` runs formatting, lint, type checks, builds and every unit test. Run it, the hub's whole suite or every browser test only when nothing else is using your machine, and `pnpm test:compose` only while you change `tests/compose`.

The hub's tests start their own PostgreSQL in Docker. If a run is killed, its database stays until the next run on Linux removes it. Turbo reuses successful results when inputs match, including across worktrees of the same clone. Use `pnpm verify:uncached` to rerun every task.

If you can push to this repository, you can run CI on a branch before you open a pull request: push it and run `gh workflow run ci.yml --ref <branch>`. This leaves out the installation upgrade test, which runs on pull requests whose base branch has `tests/compose/orchard.ts`. Add `-f macos=true` to also run the agent's tests and its release build on a Mac.

A new commit cancels the previous CI run for that pull request. On `main`, a run in progress finishes and a newer push replaces only a run that is waiting to start, so the newest commit always gets a run and merges made meanwhile share it. The six end-to-end jobs run one at a time there, which leaves runners for pull requests and makes a run take about 45 minutes. A merge made just after a run starts waits for that run to finish, so a hub that follows `main` can run a broken merge for about 90 minutes before a run reports it. Later pushes wait behind a run that is stuck, so cancel it. Manual runs and reruns are independent.

CI also runs [end-to-end tests](end-to-end-tests.md), and checks the project invariants on `main`, in manual runs, and when a pull request touches what they read, which is `packages/domain` and the packages it depends on. Run `pnpm test:invariants` to check the invariants locally.

GitHub hosts CI by default. Setting the repository's `USE_BOAT` Actions variable to `true` moves the Linux builds and tests to Boat for approved accounts' pull requests and manual runs. Re-running a job uses GitHub's. If Boat can't start a runner, cancel the run and select **Re-run all jobs** to use GitHub's. Pushes to `main` and pull requests from forks always use GitHub's.

Setting the `MAC_RUNNER` Actions variable to another runner's label moves the iOS simulator workflow, and the macOS agent tests on `main` and in manual runs, to that runner. `AGENT_TEST_TARGETS_AT_ONCE=4 pnpm test:unit --filter=@fleetfrog/agent` runs the agent's test targets four at a time on your own machine. CI runs them one at a time, because tests in different targets can disturb each other. Delete the variable to return them to GitHub's Macs. If a job is already waiting for that runner, cancel the run and select **Re-run all jobs** afterwards. The Mac release build check, the Version packages pull request and the release workflow always use GitHub's. So do pull requests from forks, unless one changes the workflow itself, so read a fork's workflow changes before you approve its run.

The agent's tests run on a Mac on `main` and on the Version packages pull request. On other pull requests GitHub marks **Agents on macOS** as skipped, so test an agent change on a Mac yourself or with a manual run. The tests wait for the Linux checks to pass. Before requesting a Mac, CI looks for a previous macOS test result with the same inputs and skips the tests when Turbo finds one. If the lookup fails, CI runs the tests.

The **Mac release build** check runs only on the Version packages pull request and in manual runs that ask for it. It is skipped when an earlier run built the same agent.

When a pull request to `main`, or the merges since the last run that passed on `main`, change only `docs`, `apps/mobile`, changesets and the Markdown files at the top of the repository, CI skips the end-to-end tests and the **Hub image** check, which read none of those files. The six end-to-end checks still report as passed. If CI can't tell what a change touches, it runs everything.

The **Windows agent** workflow runs when the agent changes. It tests the [Windows build](../../apps/agent/README.md#try-it-on-windows) and saves the program for x64 and ARM PCs with the run. It isn't required to merge. Neither it nor the mobile workflows run on the Version packages pull request, which changes only version numbers and changelogs in those apps.

When CI, the release workflow or the Windows agent workflow fails on `main`, the **Main alerts** workflow opens an issue labelled `main-alert` and assigns it to the repository's owner. Close the issue once `main` is fixed, because no new one is opened for that workflow while it is open. `AGENTS.md` tells agents to check for these issues when they start work, fix the cause and close them. It also opens one when jobs have waited more than 20 minutes for the `MAC_RUNNER` runner and none is running there.

The **CodeQL** workflow scans `main` for security problems about once a day, after a CI run there, and when the workflow itself changes. It doesn't run on other pull requests. Code scanning's default setup must stay off in the repository's settings, because GitHub rejects this workflow's results while it is on.

Describe each change that people will notice in a [changeset](releasing.md#versions).

## Update the screenshots

`pnpm screenshots` captures the images in the main README, the ones on the website and the website's social preview, using the demo. It needs Chromium, which `pnpm exec playwright install chromium` installs. Each release runs it, so run it yourself only to see how they'll look.

## Build from source

```sh
pnpm install
pnpm --filter @fleetfrog/agent build
apps/agent/dist/fleetfrog --version
```

The version ends with the commit you built, such as `1.2.0 (62ffe9baa)`, with `-dirty` added if you had uncommitted changes. A build outside a Git checkout shows only the version.

An agent you build yourself never updates itself. Pull and build again to update it.

Docker can't see the commit, so pass it when you build the hub's image:

```sh
docker build -f apps/hub/Dockerfile --build-arg FLEETFROG_COMMIT=$(git describe --always --exclude='*' --abbrev=9 --dirty) .
```

A hub you build from source checks GitHub for its version's agent downloads before it offers updates. While any are missing, it checks again every two minutes. If the hub can't reach GitHub, hits a rate limit or has [release checks turned off](../hosting.md#turn-off-the-check-for-new-versions), agents can still update using their own connections. The published hub image skips this check.
