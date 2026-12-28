# Effect and Alchemy examples

These examples use the versions of [Effect](../../pnpm-workspace.yaml) and [Alchemy](../../apps/hub/package.json) FleetFrog depends on. The installed source always comes first. Before you change the version of Effect or Alchemy, check the peer ranges that Alchemy declares.

Local checkouts live under `~/.cache/fleetfrog/references/<owner>/<repo>`. The links open the same revisions on GitHub. The checkouts are optional and sit outside the workspace. No install or build is needed to read them.

- [Effect-TS/effect](https://github.com/Effect-TS/effect/tree/97bb35b0d030a3423dd7ddb3517adfe7a1e4592b) at `effect@4.2.1`. For a signed-in route see `examples/ui/auth/src/App.ts` and `App.play.test.ts`. For cancellation see `examples/ui/interrupting-commands/src/Uploads.ts` and `Uploads.scene.test.ts`. For live RPC reads compare `packages/effect/src/ui/UiRpc.ts` with `packages/effect/test/ui/UiRpc.test.ts`. For exported failures compare `packages/effect/src/observability/OtlpTracer.ts` with `packages/effect/test/observability/OtlpTracer.test.ts`.
- [Effect-TS/ui](https://github.com/Effect-TS/ui/tree/9a74c8278e18ceea2ef0aa153d1b78fb69a8694a) at `9a74c827`. Compare `examples/auth/src/App.ts` with the bundled example when translating older examples that import `@effect/ui`. Follow the bundled version for new code.
- [alchemy-run/alchemy](https://github.com/alchemy-run/alchemy/tree/2de9f7785a9089e270d93730e3172e7e50094e6c) at `v2.0.0-beta.88`. Start in `examples/cluster-domain/packages/domain` with `src/Account/Account.aggregate.ts` and `test/Bank.story.test.ts`. In `packages/server/src` in the example, compare `BankLive.ts`, `Docker/Bank.ts` and `AWS/Bank.ts`. For client behaviour and trace propagation, pair `packages/domain/src` with `packages/integration-tests/test/Domain` in the repo root. Look for `Cli`, `Ai` for MCP, `EffectUI` and `Telemetry` in both.
- [joelhooks/rat-stack](https://github.com/joelhooks/rat-stack/tree/8666bd300b324de885c7ad2a8c94c37c761dacf8) at `8666bd30`. Follow `inspectFile` from `packages/core/src/inspect-file.ts` to `apps/cli/src/command.ts`. Read `apps/cli/test/cli.e2e.test.ts` for checks against the built CLI, its generated API and its MCP server.
- [UsefulSoftwareCo/executor](https://github.com/UsefulSoftwareCo/executor/tree/82cc06225e2a56a38892c08d249442578b7a91c6) at `82cc0622`. Start in `apps/hosted/server`. Compare `src/implementation/mcp-http.ts` with `test/hosted/mcp-round-trip.test.ts`. Follow `authenticatedMcp` into both `apps/hosted/self-host/src/mcp.ts` and `apps/hosted/cloud/src/infrastructure/mcp.ts`.

To recreate a missing checkout with a recent Git, use the repository name and full commit from its link. For example, run the following from the directory where you keep references.

```sh
git clone --depth 1 --revision=97bb35b0d030a3423dd7ddb3517adfe7a1e4592b https://github.com/Effect-TS/effect.git Effect-TS/effect
```
