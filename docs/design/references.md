# Effect and Alchemy source guide

Start with the version in [FleetFrog's catalogue](../../pnpm-workspace.yaml) and the installed source. The examples below are snapshots for [v1](v1.md), checked on 20/12/2026. Use the example closest to the behaviour you need, then read the test that exercises it.

FleetFrog pins `effect`, `@effect/platform-node` and `@effect/sql-pg` at 4.2.1. [Effect 4.2](https://effect.website/blog/releases/effect/42) introduced `effect/ui` and `effect/ui/html`. Alchemy and `@alchemy.run/domain` at 2.0.0-beta.88 declare `effect ~4.2.0`. Recheck those peer ranges before changing the minor version.

## Start the local trace viewer

Use a trusted local Docker context with [Docker Engine 28 or later](https://docs.docker.com/engine/network/port-publishing/). Earlier versions can expose a loopback port to other machines on the same network. The viewer has no sign-in. Use synthetic data on a private development host.

In a separate terminal at the repository root, run the following command and leave it running.

```sh
pnpm dev:traces
```

Docker starts [Jaeger](https://www.jaegertracing.io/docs/2.23/getting-started/) with an in-memory store. It publishes the viewer on `127.0.0.1:16686` and the OTLP/HTTP receiver on `127.0.0.1:14318`. Wait for Jaeger to print `Everything is ready` in this terminal before enabling export. If Docker reports a port conflict, leave export off until you can start the viewer on both ports. Press Ctrl+C to stop the viewer and discard its data.

Start the hub with `FLEETFROG_TRACE_PORT=14318` and run one of the examples below. After the first batch arrives, open `http://127.0.0.1:16686` on the same machine. Under **Service**, select **fleetfrog-hub**. Choose a **Span Name** and select **Find Traces**. Open a result to see its timeline. If the service list is empty, give the hub a few seconds to send its first batch, then reload.

The viewer runs separately from the Alchemy Domain trial. Keep `ALCHEMY_TELEMETRY_DISABLED=1` for Alchemy commands. The viewer [disables its own tracing](https://www.jaegertracing.io/docs/2.23/operations/monitoring/) so searches show only the services that sent it spans.

## Trace a machine rename

Run the [hub tracing tests](../../apps/hub/src/hubTracing.test.ts) without a collector.

```sh
pnpm --filter @fleetfrog/hub test:unit src/hubTracing.test.ts
```

The tests use the dashboard RPC handlers and a temporary PostgreSQL schema. A temporary HTTP server on loopback captures the OTLP request body. A missing machine should produce a failed lookup and a typed `MachineNotFound` reply. After the machine joins, the same call should save its new name.

To inspect live spans, [start the viewer](#start-the-local-trace-viewer) and run the demo from the repository root.

```sh
FLEETFROG_TRACE_PORT=14318 pnpm dev:demo
```

Open the dashboard URL printed by Vite. The other Vite URL serves the website. Open **Settings**, select a machine under **Fleet**, change **Display name** and press Enter. Look for `RenameMachine` under `fleetfrog-hub`. Its child spans show the session check, lookup, write and activity record.

Jaeger can mark a rename or project edit **Incomplete** when the caller passes a parent ID but only the hub exports spans. Check the hub operation and its children in the timeline.

The hub bypasses environment proxies and sends batches directly to `http://127.0.0.1:14318/v1/traces`. Stop the receiver and rename the machine again. The dashboard should still show the new name. The exporter gives each attempt two seconds to finish, including the response body. After three failed retries it drops queued spans and pauses for a minute. Restart the hub without `FLEETFROG_TRACE_PORT` to turn export off. OpenTelemetry environment variables alone cannot enable it.

## Trace a history import

Follow the [signed-in trial](projects-prototype.md) with the local viewer enabled. Keep the paired agent running and the reader grant active. [Approve a folder](codex-history.md#approve-a-folder), then [preview and import the Codex example](codex-history.md#preview-and-import-on-the-paired-machine). Under `fleetfrog-hub`, search for `HistoryBatch` to find the first upload. Search for `HistorySource` to include previews and replays.

The Rust agent generates a new trace ID for each command. The hub keeps that ID and shows each request at the top of the trace. The agent sends no spans. Older agents omit trace context, so the hub groups their requests by WebSocket connection. A gap between source checks can include reading files, waiting for confirmation and checking the preview again.

| What to look for                       | How to read it                                                                                                                                                                       |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `HistorySource`                        | The hub rechecks the source and folders. A preview stops here.                                                                                                                       |
| `HistoryPosition`                      | The agent asks where to resume. A replay can finish without sending a batch.                                                                                                         |
| `HistoryBatch`                         | Count requests to measure activity. A repeated batch can acknowledge data the hub already has.                                                                                       |
| `History.position` or `History.append` | The time before `History.transaction` includes input checks and waiting for one of two import slots. The transaction includes acquiring a connection and committing or rolling back. |

Check the inner operation even if the RPC succeeded. For example, the hub can acknowledge a held batch as `History.append.Held`. If `HistorySource.Denied` appears without an inner operation, check the machine pairing. An error on `HistorySource` alone can mean the hub could not look up the machine. For `History.source.Invalid`, copy the lowercase source ID from the dashboard. For `History.source.Denied`, check the approval and folder. For `History.source.Unavailable`, check the hub and database.

The hub groups source management, malformed input and requests refused before decoding under `History.request`. For reads, look for `History.Sessions`, `History.Search`, `History.Session` or `History.Usage`.

`.Interrupted` means the operation ended through interruption alone. If rollback also fails, the trace shows an error. A disconnected request may already have committed. Use the normal resume check to find out.

Stop the viewer and leave the hub and agent running. [Import the Claude Code example](codex-history.md#import-a-claude-code-session-from-the-same-checkout) and search for its tool result. With just the two examples, check for 105 input and 47 output tokens. Repeat the import and check that the totals stay the same.

Export is optional and retries can deliver the same span more than once. Count each span ID once per trace. The hub never uses these IDs for access or to decide what to import.

## Add a hub operation

- Declare the payload, result and expected errors in the shared RPC group. Let Effect RPC decode the request and propagate trace context. Keep access checks in the hub even when the dashboard hides a control.
- Compose services in [HubServices](../../apps/hub/src/hubServices.ts). Use `Effect.gen` for the handler and a stable `Effect.fn("Service.operation")` name for each service call worth timing. [MachineStore.find](../../apps/hub/src/machines/machineStore.ts) keeps a missing machine distinct from a database failure. Use the existing RPC span for the handler.
- [HubTracing](../../apps/hub/src/hubTracing.ts) selects spans for machine renames, project operations and history. Use fixed names and a closed list of permitted operations and outcomes. Keep request values out of names. Export IDs, timing, kind and status code only, alongside fixed service and SDK metadata. Exception messages and stacks can contain input even when attributes are empty. Check the serialised bytes for both success and failure.

## Find an example

Local checkouts live under `~/.cache/fleetfrog/references/<owner>/<repo>`. The links open the same revisions on GitHub. The checkouts are optional and sit outside the workspace. No install or build is needed to read them.

- [Effect-TS/effect](https://github.com/Effect-TS/effect/tree/97bb35b0d030a3423dd7ddb3517adfe7a1e4592b) at `effect@4.2.1`. For a signed-in route see `examples/ui/auth/src/App.ts` and `App.play.test.ts`. For cancellation see `examples/ui/interrupting-commands/src/Uploads.ts` and `Uploads.scene.test.ts`. For live RPC reads compare `packages/effect/src/ui/UiRpc.ts` with `packages/effect/test/ui/UiRpc.test.ts`. For exported failures compare `packages/effect/src/observability/OtlpTracer.ts` with `packages/effect/test/observability/OtlpTracer.test.ts`.
- [Effect-TS/ui](https://github.com/Effect-TS/ui/tree/9a74c8278e18ceea2ef0aa153d1b78fb69a8694a) at `9a74c827`. Compare `examples/auth/src/App.ts` with the bundled example when translating older examples that import `@effect/ui`. Follow the bundled version for new code.
- [alchemy-run/alchemy](https://github.com/alchemy-run/alchemy/tree/2de9f7785a9089e270d93730e3172e7e50094e6c) at `v2.0.0-beta.88`. Start in `examples/cluster-domain/packages/domain` with `src/Account/Account.aggregate.ts` and `test/Bank.story.test.ts`. Compare `packages/server/src/BankLive.ts`, `Docker/Bank.ts` and `AWS/Bank.ts` within the example. For client behaviour and trace propagation, pair `packages/domain/src` with `packages/integration-tests/test/Domain` in the repo root. Look for `Cli`, `Ai` for MCP, `EffectUI` and `Telemetry` in both.
- [joelhooks/rat-stack](https://github.com/joelhooks/rat-stack/tree/8666bd300b324de885c7ad2a8c94c37c761dacf8) at `8666bd30`. Follow `inspectFile` from `packages/core/src/inspect-file.ts` to `apps/cli/src/command.ts`. Read `apps/cli/test/cli.e2e.test.ts` for checks against the built CLI, its generated API and its MCP server.
- [UsefulSoftwareCo/executor](https://github.com/UsefulSoftwareCo/executor/tree/82cc06225e2a56a38892c08d249442578b7a91c6) at `82cc0622`. Start in `apps/hosted/server`. Compare `src/implementation/mcp-http.ts` with `test/hosted/mcp-round-trip.test.ts`. Follow `authenticatedMcp` into both `apps/hosted/self-host/src/mcp.ts` and `apps/hosted/cloud/src/infrastructure/mcp.ts`.

To recreate a missing checkout with a recent Git, use the repository name and full commit from its link. For example, run the following from the directory where you keep references.

```sh
git clone --depth 1 --revision=97bb35b0d030a3423dd7ddb3517adfe7a1e4592b https://github.com/Effect-TS/effect.git Effect-TS/effect
```

## Check hosting assumptions

In Executor's `apps/hosted/self-host`, start at `Dockerfile`. Follow `executor-host serve` into `native/main.go` for key generation, readiness and the separate telemetry collector. Follow `src/worker.ts` for the embedded PGlite database. The [self-host guide](https://executor.sh/docs/run/self-host/deploy) shows how the same image runs on a private machine or a cloud host.

Compare that with `apps/hosted/cloud/alchemy.run.ts` and `apps/hosted/cloud/src/infrastructure/database.ts`. To see where the two deployments share schema changes, follow `migrateHostedSchemas` and `migrateHostedDatabase` in `apps/hosted/server/src/implementation/migrations.ts`. These examples don't establish whether Alchemy Cluster can use embedded Postgres.

In Alchemy, compare `packages/effect-cluster/src/Docker/SwarmPool.ts` and `Database.ts` with `packages/integration-tests/test/Cluster/Domain.test.ts` and `fixtures/domain/crash.ts` beside it. Check how many runners a recovery test needs. For command retries and immediate reads across clients, see `packages/integration-tests/test/Domain/Ai.test.ts` and [command consistency](https://alchemy.run/domain/command/).

## Review a FleetFrog change

Name the behaviour the upstream example demonstrates and the part FleetFrog has to prove independently. For example, a Domain story can show that a repeated command leaves one link. Only running against the chosen storage can show that this still holds after a restart.

- **Who makes the decision?** Try the same edit through the dashboard and a permitted agent. Revoke access and retry from the same session. Both clients should get the hub's decision. Check that a denied lookup reveals no private project names.
- **What can fail?** Follow malformed input from the Schema decoder and an expected rejection from the project decision. Each should reach the caller as a distinct, typed outcome. Keep interruption separate so leaving a page never reports a failed edit.
- **Who owns the work?** Find the Effect scope that closes each socket, subscription or background task. Change projects during a live read, lose the connection and sign out. Check that the old subscription ends, a late reply cannot replace the new project and reconnecting opens only one live read. Reopen a deep link and complete the task by keyboard.
- **What survives failure?** Lose a reply after commit. Retry with the same command ID and confirm one change. Try a conflicting edit with a different ID and check the caller can distinguish it from a lost connection. Seed the previous schema with [upgradedTestDatabase](../../apps/hub/src/persistence/migrations/upgradedTestDatabase.ts) and read the upgraded records through the hub.
- **What leaves the process?** Follow one operation across the exported spans. Inspect a rejected request and a failed import for private content. Repeat with the exporter unavailable and check the same result reaches the caller.
