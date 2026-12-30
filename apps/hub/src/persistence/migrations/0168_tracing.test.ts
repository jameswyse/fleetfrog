import { ConfigProvider, Effect, Layer, SubscriptionRef } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { HubTracing } from "../../hubTracing.ts";
import { TraceStore } from "../../settings/traceStore.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const upgrade = upgradedTestDatabase(
  "0168_tracing",
  SqlClient.SqlClient.use((sql) =>
    sql`insert into settings (id) values (1) on conflict (id) do nothing`.pipe(Effect.asVoid),
  ),
);

const start = (path: string) =>
  TraceStore.layer.pipe(
    Layer.provide(
      HubTracing.pipe(
        Layer.provide(
          ConfigProvider.layer(
            ConfigProvider.fromUnknown({
              OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: "http://127.0.0.1:36186/" + path,
            }),
          ),
        ),
      ),
    ),
    Layer.fresh,
  );

test(
  "upgrading leaves tracing off and a restart remembers only the configured receiver",
  liveEffect(() =>
    Effect.gen(function* () {
      const read = TraceStore.use((store) => SubscriptionRef.get(store.settings));

      yield* Effect.gen(function* () {
        assert.deepEqual(yield* read, { enabled: false });
        const store = yield* TraceStore;
        yield* store.update({ enabled: true });
      }).pipe(Effect.provide(start("private-path")));

      assert.deepEqual(yield* Effect.provide(read, start("private-path")), { enabled: true });
      assert.deepEqual(yield* Effect.provide(read, start("other-path")), { enabled: false });
      const sql = yield* SqlClient.SqlClient;
      const rows = yield* sql`select tracing_receiver_hash from settings`;
      assert.notContains(JSON.stringify(rows), "private-path");
    }).pipe(Effect.provide(upgrade)),
  ),
);
