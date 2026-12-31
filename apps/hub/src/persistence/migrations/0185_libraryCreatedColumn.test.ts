import { randomUUID } from "node:crypto";

import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { defaultPreferences } from "@fleetfrog/protocol/domain/preferences";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { PreferencesStore } from "../../settings/preferencesStore.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());

const original = {
  ...defaultPreferences,
  library: {
    ...defaultPreferences.library,
    hiddenColumns: ["saved", "size"],
    columnOrder: ["machine", "saved", "version"],
  },
};

const open = {
  ...original,
  library: { ...original.library, hiddenColumns: [], columnOrder: [] },
};

const upgrade = upgradedTestDatabase(
  "0185_libraryCreatedColumn",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    yield* sql`insert into users ${sql.insert({
      id: owner,
      email: "owner@example.test",
      display_name: "Owner",
      role: "admin",
      created_at: "2026-09-01T10:00:00.000Z",
      preferences_json: JSON.stringify(original),
    })}`;
    yield* sql`insert into settings(id,open_preferences_json) values (1,${JSON.stringify(open)})`;
  }),
);

test(
  "upgrading hides Created and retains an owner's Library columns and their order",
  testEffect(() =>
    Effect.gen(function* () {
      const { get } = yield* PreferencesStore;
      const saved = yield* get(owner);
      const publicView = yield* get(null);

      assert.deepEqual(saved.library.hiddenColumns, ["saved", "size", "created"]);
      assert.deepEqual(saved.library.columnOrder, ["machine", "saved", "version"]);
      assert.deepEqual(publicView.library.hiddenColumns, ["created"]);
    }).pipe(Effect.provide(PreferencesStore.layer.pipe(Layer.provideMerge(upgrade)))),
  ),
);
