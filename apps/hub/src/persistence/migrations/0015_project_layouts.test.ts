import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { assert, describe, test } from "ubqtest";

import { defaultProjectLayout, ProjectGroupId } from "@fleetfrog/protocol/domain/projectLayout";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { PreferencesStore } from "../../settings/preferencesStore.ts";
import { ProjectLayoutStore } from "../../settings/projectLayoutStore.ts";
import { TestDatabase } from "../testDatabase.ts";
import { upgradedTestDatabase } from "./upgradedTestDatabase.ts";

import type { ProjectLayout } from "@fleetfrog/protocol/domain/projectLayout";

const ada = UserId.make("0b8f6a52-7f9e-4c55-9a8e-2f4a1c9d3e10");
const grace = UserId.make("1c8f6a52-7f9e-4c55-9a8e-2f4a1c9d3e10");
const shop = RepositoryKey.make("remote:github.com/acme/shop");

const adaLayout: ProjectLayout = {
  sort: "updated",
  groupByOwner: true,
  pinned: [shop],
  groups: [
    {
      id: ProjectGroupId.make("2d8f6a52-7f9e-4c55-9a8e-2f4a1c9d3e10"),
      name: "Work",
      repositories: [shop],
    },
  ],
  collapsed: ["pinned"],
};

const Stores = Layer.merge(PreferencesStore.layer, ProjectLayoutStore.layer);

const user = (id: UserId, email: string, preferences: unknown) => ({
  id,
  email,
  display_name: email,
  role: "admin",
  password_hash: "unused",
  created_at: "2026-09-01T00:00:00.000Z",
  preferences_json: preferences === null ? null : JSON.stringify(preferences),
});

const Migrated = Stores.pipe(
  Layer.provideMerge(
    upgradedTestDatabase(
      "0015",
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;

        yield* sql`insert into users ${sql.insert(
          user(ada, "ada@example.com", {
            colorScheme: "dark",
            blurPersonal: true,
            projects: adaLayout,
          }),
        )}`;
        yield* sql`insert into users ${sql.insert(
          user(grace, "grace@example.com", { colorScheme: "light", blurPersonal: false }),
        )}`;
      }),
    ),
  ),
);

const Fresh = Stores.pipe(Layer.provide(TestDatabase));

describe("0015_project_layouts", () => {
  test(
    "moves a layout saved with the preferences into its own column",
    testEffect(() =>
      Effect.gen(function* () {
        const layouts = yield* ProjectLayoutStore;
        const preferences = yield* PreferencesStore;
        const sql = yield* SqlClient.SqlClient;

        assert.deepEqual(yield* layouts.get(ada), { layout: adaLayout, revision: 0 });
        assert.deepEqual(yield* layouts.get(grace), {
          layout: defaultProjectLayout,
          revision: 0,
        });
        assert.deepEqual(yield* preferences.get(ada), {
          colorScheme: "dark",
          blurPersonal: true,
        });

        const [row] = yield* sql<{
          readonly preferences: string;
        }>`select preferences_json as preferences from users where id = ${ada}`;

        assert.notContains(row?.preferences, "projects");
      }).pipe(Effect.provide(Migrated)),
    ),
  );

  test(
    "refuses a save based on an older revision and returns the current layout",
    testEffect(() =>
      Effect.gen(function* () {
        const layouts = yield* ProjectLayoutStore;
        const pinned = { ...defaultProjectLayout, pinned: [shop] };

        assert.equal(yield* layouts.save(null, pinned, 0), 1);

        const conflict = yield* layouts.save(null, defaultProjectLayout, 0).pipe(Effect.flip);

        assert.deepEqual(conflict.current, { layout: pinned, revision: 1 });
        assert.deepEqual(yield* layouts.get(null), { layout: pinned, revision: 1 });
      }).pipe(Effect.provide(Fresh)),
    ),
  );
});
