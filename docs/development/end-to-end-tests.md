# End-to-end tests

[Tester Army e2e](https://tester.army/e2e) runs Chromium against a real hub, two Rust agents, and temporary Git repositories. Most tests are deterministic browser flows. A few let a model drive the dashboard. The [Deterministic e2e jobs](../../.github/workflows/ci.yml) run `pnpm test:e2e:deterministic` at 1440 × 1000 (desktop) and 390 × 844 (phone) on every pull request and push to `main`, separately from `pnpm verify`. At each width, job 1 runs the tests that share a fleet and any new test files, one test at a time. Jobs 2 and 3 use two workers each for files where every test starts its own signed-in fleet. Model-driven tests run locally only.

## Set up

Complete the [development prerequisites](README.md#set-up). Run the full suite on Linux or macOS with OpenSSL installed. From the repository root, install Chromium:

```sh
pnpm install
pnpm exec playwright install chromium
```

If Chromium reports missing system libraries, run `pnpm exec playwright install --with-deps chromium`.

Deterministic tests need no model credentials. To run model-driven tests, sign in through e2e's device flow:

```sh
pnpm exec e2e login openai --device
```

Open the printed URL, enter the code, and complete sign-in. Credentials are stored outside the repository. The model is configured in [e2e.config.ts](../../e2e.config.ts).

## Run

| Command                                              | What it runs                             |
| ---------------------------------------------------- | ---------------------------------------- |
| `pnpm test:e2e:deterministic`                        | Browser tests without model calls        |
| `pnpm test:e2e:deterministic --shard 1/3`            | One third by test count, unlike CI       |
| `FLEETFROG_E2E_NARROW=1 pnpm test:e2e:deterministic` | The same tests at a phone's width        |
| `pnpm test:e2e`                                      | Every test                               |
| `pnpm test:e2e:agent`                                | Model-driven tests                       |
| `pnpm test:e2e --grep 'clone'`                       | Tests whose names match                  |
| `pnpm test:e2e tests/e2e/cleanup.e2e.ts`             | One file                                 |
| `pnpm test:e2e --headed`                             | Tests in a Chromium window you can watch |
| `pnpm test:e2e:serve`                                | The test dashboard, for you to explore   |

Before you push a change to a screen, run the files that test it. Leave the whole suite to CI, which splits it over six jobs.

Each command builds the dashboard, hub and agent, starts an isolated fleet, and waits for repository discovery. No separately running app is needed. For `pnpm test:e2e:serve`, open the printed dashboard URL and press Ctrl+C to stop.

To run all three desktop shards in parallel, build once first so they can reuse the same output. Each shard starts its own fleet and PostgreSQL container.

```sh
pnpm build --filter=@fleetfrog/web --filter=@fleetfrog/hub --filter=@fleetfrog/agent &&
  printf '%s\n' 1/3 2/3 3/3 | xargs -P 3 -n 1 pnpm test:e2e:deterministic --shard
```

Each shard starts one PostgreSQL container before Chromium opens. Each demo test starts a fresh hub with its own schema on that server, so preferences stay separate. Local runs default to one worker. Tests that share a sandbox run with `FLEETFROG_AUTH_MODE=none`, so they don't sign in. Each test that needs an account starts its own fleet with a fresh copy of the migrated template database on that server and sets up an owner in the browser with a code from `node apps/hub/dist/command.mjs set-up-code` before pairing the agents. Keep retries disabled. Use the wrapper commands above to start each run with fresh fixtures.

Recorded agent actions can replay without model calls. Use `--no-cache` for fresh model decisions. If a recording no longer replays, `--strict-cache` fails the step instead of asking the model. Steps without recordings can still use the model.

## Inspect results

If a CI job fails, download `deterministic-e2e-<width>-<shard>-<attempt>` from the workflow run. It keeps the Markdown report, failure traces and fleet logs for seven days, provided the run got far enough to write them.

Reports and failure traces are in `.e2e/runs/<sandbox-name>/`. Agent recordings are in `.e2e/cache/`. Both are ignored by Git.

While the fleet runs, inspect the repositories and agent data in the directory printed after `Temporary E2E sandbox`. Use `pnpm test:e2e:serve` to keep it running until you press Ctrl+C. When the run ends, the runner removes the sandbox and Docker discards the private PostgreSQL 18 database.

If the fleet fails to start or a test fails, open the log path printed in the terminal. Each run saves the available hub and agent logs in separate sections of `.e2e/runs/<sandbox-name>/fleet.log`. Each fleet with an account has its own `owner-*` prefix. You can also open the latest failure at `.e2e/last-failure.log`. Passing and interrupted runs leave it alone.

Each agent has its own home directory, configuration, discovery roots, session folders, archives and trash inside the sandbox. Cleanup tests permanently delete only sandbox files. Git remotes and the OIDC provider run locally. The test hub only fetches URLs on `127.0.0.1`, and the agents use an empty GitHub CLI configuration. The agents deny self-updates.

## Coverage and new tests

Projects tests link an inventory repository, check its copies on two machines, rename and group a project, choose an icon, delete a project and check how the hub handles a stale edit. Sessions tests grant a reader access, then search, filter and delete a [synthetic Codex session](../../apps/agent/tests/fixtures/codex.jsonl) that the paired agent collects on its own.

The suite also covers repository navigation and filters, Git actions and cloning, archive and trash, the audit log and cancellation, preferences, fleet settings and pairing, users and accounts, password sign-in, and local OIDC. Assertions check real Git state, files, and persisted settings.

Live GitHub data, Tailscale, external identity providers, and release downloads and agent self-updates are outside this suite. Keep unit tests for algorithms, schemas, migrations, policy rules, and platform-specific behaviour.

Add `.e2e.ts` files under `tests/e2e/`. Tag names with `[deterministic]` or `[agent]`. Use explicit locators for stable browser flows and `agent.act` for model-driven goals. Check the resulting state, not just successful clicks.

Add isolated repositories in [tools/e2e/repositories.ts](../../tools/e2e/repositories.ts). Give mutating flows separate fixtures, keep destructive paths inside the sandbox, and restore shared authentication settings even after failures. The initial discovery count is derived from the fixture list.

Fleets with an owner start with `clean-project`, `dirty-project` and `clone-project`. To give the agents files to discover on their first scan, pass a function that writes them to [`createOwnerTest`](../../tests/e2e/testOwner.ts). It runs after account setup and before the agents pair.

List the current tests with `rg '^\s*test\w*[(]' tests/e2e`.
