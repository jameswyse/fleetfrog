import { NodeServices } from "@effect/platform-node";
import { DateTime, Duration, Effect, Schema } from "effect";
import { ChildProcessSpawner } from "effect/process";
import { assert, test } from "ubqtest";

import { installation } from "@fleetfrog/hub/testInstallation";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { cliProcess, connectToHub } from "./testCli.ts";

test(
  "an admin's settings token reads the alerts through the CLI and MCP, and other tokens can't",
  liveEffect(() =>
    Effect.gen(function* () {
      const { alerts, grant, rpc, signIn, url } = yield* installation;
      const startedAt = DateTime.makeUnsafe("2026-09-01T00:00:00Z");

      const alert = {
        condition: "backup-failed",
        title: "Backup to the bucket failed",
        detail: "The bucket is full.",
      } as const;

      const failed = {
        ...alert,
        state: "holds",
        subject: "bucket",
        fixPath: "/settings/backups",
        machineId: null,
        after: Duration.zero,
        since: startedAt,
      } as const;

      yield* alerts.settle([failed]);

      const settingsGrant = Effect.fnUntraced(function* (cookie: string) {
        const { id, env } = yield* grant(cookie, "read");

        const allow = rpc(cookie, {
          _tag: "Update",
          id,
          revision: 1,
          projects: "all",
          historyRead: false,
          settingsWrite: true,
          label: "Workshop",
        });

        return { env, allow };
      });

      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

      const read = (env: Record<string, string>, ...options: ReadonlyArray<string>) =>
        spawner.string(cliProcess(["alerts", ...options], { env }), { includeStderr: true });

      const { env, allow } = yield* settingsGrant(yield* signIn("owner"));
      const refusal = /Alerts need an admin's token/;
      assert.match(yield* read(env), refusal);
      yield* allow;

      const answer = {
        alerts: [
          {
            ...alert,
            level: "critical",
            link: `${url}/settings/backups`,
            startedAt: DateTime.formatIso(startedAt),
            machineId: null,
            dismissed: false,
          },
        ],
      } as const;

      assert.match(JSON.parse(yield* read(env, "--json")), answer);

      yield* alerts.settle([]);
      const [{ dismissed: _, ...ended }] = answer.alerts;
      const withPast = { alerts: [], past: [{ ...ended, endedBecause: "removed" }] };
      assert.match(JSON.parse(yield* read(env, "--past", "--json")), withPast);
      yield* alerts.settle([failed]);

      yield* alerts.settle([]);

      const pastPage = Schema.decodeUnknownEffect(
        Schema.fromJsonString(
          Schema.Struct({
            past: Schema.Array(Schema.Struct({ id: Schema.String })),
            next: Schema.optionalKey(Schema.String),
          }),
        ),
      );

      const recent = yield* pastPage(
        yield* read(env, "--conditions", "backup-failed", "--limit", "1", "--json"),
      );

      assert.equal(recent.past.length, 1);
      assert(recent.next);
      assert.equal(recent.past[0]?.id, recent.next);
      const older = yield* pastPage(yield* read(env, "--before", recent.next, "--json"));
      assert.equal(older.past.length, 1);
      assert(older.past[0]?.id !== recent.next);
      assert.equal(older.next, undefined);
      yield* alerts.settle([failed]);

      const mcp = yield* connectToHub(env);
      const tool = (yield* mcp.listTools()).find(({ name }) => name === "alerts-list");
      assert(tool);
      assert.match((yield* mcp.callTool({ tool, arguments: {} })).structuredContent, answer);

      const member = yield* settingsGrant(yield* signIn("member", "user"));
      yield* member.allow;
      assert.match(yield* read(member.env), refusal);
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);
