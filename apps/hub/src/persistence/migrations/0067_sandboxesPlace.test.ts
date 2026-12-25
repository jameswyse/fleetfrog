import { Effect, SubscriptionRef } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { MachineGroupId } from "@fleetfrog/protocol/domain/machineGroup";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { SandboxesPlaceStore } from "../../sandboxes/sandboxesPlaceStore.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const orchard = MachineGroupId.make("0ac4a4d0-0000-4000-8000-000000000000");

const upgrade = upgradedTestDatabase(
  "0067_sandboxesPlace",
  SqlClient.SqlClient.use((sql) =>
    Effect.all([
      sql`insert into settings (id) values (1)`,
      sql`insert into machine_groups (id, name, position) values (${orchard}, 'Orchard', 0)`,
    ]),
  ).pipe(Effect.asVoid),
);

const savedPlace = SandboxesPlaceStore.use(({ before }) => SubscriptionRef.get(before)).pipe(
  Effect.provide(SandboxesPlaceStore.layer),
);

const place = (before: MachineGroupId) =>
  SandboxesPlaceStore.use((store) => store.place(before)).pipe(
    Effect.provide(SandboxesPlaceStore.layer),
  );

test(
  "sandboxes come last after an upgrade, keep the place they're given, and lose it with its group",
  liveEffect(() =>
    Effect.gen(function* () {
      assert.equal(yield* savedPlace, null);

      yield* place(orchard);
      assert.equal(yield* savedPlace, orchard);

      yield* SqlClient.SqlClient.use((sql) => sql`delete from machine_groups`);
      assert.equal(yield* savedPlace, null);

      yield* place(orchard);
      assert.equal(yield* savedPlace, null);
    }).pipe(Effect.provide(upgrade)),
  ),
);
