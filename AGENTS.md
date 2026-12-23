# FleetFrog

- Run everything through pnpm. `devEngines` pins Node 26, which may differ from the `node` on `PATH`, so use `pnpm exec node` for one-off scripts.
- `packages/protocol` is consumed as TypeScript source and Node runs the hub without a build step, so relative imports need `.ts` extensions and code must use erasable syntax only.
- The hub's database and the agent's files (its config, policy, archive records and trash) store data that was written under older schemas. When a schema change would stop existing data from decoding, such as a new required field, a renamed field or a removed variant, migrate that data as part of the change. For the hub, add a migration under `apps/hub/src/persistence/migrations` and test it by migrating a database from before the change and reading it back, using `upgradedTestDatabase`. `packages/protocol/src/domain/hubEvent.stored.json` records the audit log entries earlier versions stored: add to it when you add an event or a field, and never change an entry to make a test pass. The hub refuses to start on a database with a migration it doesn't know, which is what stops an older version reading newer data. So when a change stores something the previous version can't read, such as a new project event, add a migration even if no table changes. On the hub, a row that fails to decode fails every query that reads it. On the agent, an archive record or trash item that fails to decode is skipped, so it disappears without an error.
- The project runner keeps every project event and its latest state in the `runner` schema and decodes them with the current `packages/domain` schemas. No migration rewrites them, so a new version must read everything an earlier one stored. Make new fields optional, and keep old events decoding under their original names. `packages/domain/src/Project/Project.aggregate.stored.json` records what earlier versions stored: add to it when you add an event or a field, and never change an entry to make a test pass. The Hosting workflow also upgrades an installation of the base branch to the pull request.
- Releases ship the Rust agent in `apps/agent`. Keep its wire types in `src/protocol.rs` compatible with `packages/protocol`. Add crates with `pnpm add crate:<name>` in `apps/agent`.
- `apps/site` is the fleetfrog.dev website, which Cloudflare Workers Builds builds and deploys. Its README lists the Worker's build settings.
- To add a policy tier, add it to `Tier` in `packages/protocol` and give it a default in `Tier::allowed_by_default` in `apps/agent/src/protocol.rs`. Existing machines take that default when the agent first runs and record it in their policy file, so don't change a tier's default expecting existing machines to follow.
- `docs/backlog.md` holds ideas for later phases. Record new ideas there instead of building them.
- `pnpm verify` runs formatting, lint, typecheck, build and unit tests. The pre-commit hook formats and lints staged files and typechecks everything.
- TypeScript unit tests run on ubq (the `ubqtest` package), which has no `it`, `expect` or globals. Read `pnpm exec ubq guide` in the package before writing a test. Run hub tests with `pnpm --filter @fleetfrog/hub test:unit [ubq arguments]` so Docker starts a disposable PostgreSQL database. To run an Effect as a test, pass it to `testEffect` or `liveEffect` from `@fleetfrog/testing/effectTest`, as in `test("name", testEffect(() => Effect.gen(...)))`. `testEffect` provides `TestClock` and `TestConsole`, and `liveEffect` uses the real services.
- Run CLI and MCP process tests from the repository root with `pnpm test:unit --filter=@fleetfrog/client-tests` so Turbo builds the CLI first. Running the package script directly skips that build.
- Write commit messages as Conventional Commits, such as `fix(web): centre rows in the Projects grid`.
- Add a changeset for each change people will notice, naming the package it changes, such as `pnpm changeset --patch @fleetfrog/web -m 'Centre rows in the Projects grid.'`. Don't run `pnpm changeset version`: the release workflow runs it in a Version packages pull request, and merging that pull request releases the version. Leave merging it to the user. `docs/releasing.md` explains the process.
- If `AGENTS.local.md` exists, read and follow it. It holds the maintainer's instructions for their own machines and is ignored by Git.

## Learning more about Effect

This repository uses the Effect TypeScript library, version 4. Its APIs differ from Effect 3: RPC, HTTP, SQL, sockets, processes and the CLI have their own modules, such as `effect/rpc` and `effect/cli`, which were under `effect/unstable/*` before 4.0.0-rc.118.

Before writing any Effect code, first read `node_modules/effect/AGENTS.md` **completely**, and follow the links in the file when required.

If you need to learn more about particular Effect APIs and concepts that the guide doesn't cover, search through the source code in `node_modules/effect/src` rather than relying on memory.

For v1 work on Effect UI, Alchemy Domain, tracing or the CLI and MCP tools, the [source guide](docs/design/references.md) pairs upstream examples with tests and identifies which versions they use.
