import { randomUUID } from "node:crypto";

import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import {
  defaultPreferences,
  defaultGridColumns,
  defaultLibraryView,
  defaultLocalWorkView,
  defaultPullRequestsView,
  defaultSessionsView,
  defaultSkillsView,
  defaultUsageView,
} from "@fleetfrog/protocol/domain/preferences";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { PreferencesStore } from "../../settings/preferencesStore.ts";
import { upgradedProjectsView, upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const newcomer = UserId.make(randomUUID());

const personal = {
  colorScheme: "dark",
  blurPersonal: true,
  fleet: {
    sort: { by: "memory", descending: true },
    compact: true,
    grouped: false,
    hideEmptyGroups: true,
    hiddenColumns: ["cpu", "repositories"],
  },
};

const shared = {
  colorScheme: "light",
  blurPersonal: false,
  fleet: {
    sort: null,
    compact: true,
    grouped: true,
    hideEmptyGroups: false,
    hiddenColumns: ["disk"],
  },
};

const withNewColumnsHidden = <View extends { readonly hiddenColumns: readonly string[] }>(
  view: View,
) => ({
  ...view,
  hiddenColumns: [...view.hiddenColumns, "network", "temperature", "status"],
  columnOrder: [],
  showStats: false,
});

const upgrade = upgradedTestDatabase(
  "0023_projectsView",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users (id, email, display_name, role, created_at, preferences_json)
      values
        (${owner}, 'owner@example.test', 'Owner', 'admin', '2026-01-01T00:00:00.000Z', ${JSON.stringify(personal)}),
        (${newcomer}, 'new@example.test', 'New', 'admin', '2026-01-01T00:00:00.000Z', null)`;
    yield* sql`insert into settings (id, open_preferences_json) values (1, ${JSON.stringify(shared)})`;
  }),
);

test(
  "an upgrade keeps saved preferences and starts Projects with compact rows in groups",
  testEffect(() =>
    Effect.gen(function* () {
      const { get } = yield* PreferencesStore;

      assert.deepEqual<unknown>(yield* get(owner), {
        ...personal,
        fleet: withNewColumnsHidden(personal.fleet),
        projects: upgradedProjectsView,
        sessions: defaultSessionsView,
        library: defaultLibraryView,
        openLibraryProjects: [],
        machine: {},
        usage: defaultUsageView,
        libraryScripts: false,
        fahrenheit: false,
        repositoryView: "local-work",
        localWork: defaultLocalWorkView,
        pullRequests: defaultPullRequestsView,
        gridColumns: defaultGridColumns,
        skills: defaultSkillsView,
      });
      assert.deepEqual<unknown>(yield* get(null), {
        ...shared,
        fleet: withNewColumnsHidden(shared.fleet),
        projects: upgradedProjectsView,
        sessions: defaultSessionsView,
        library: defaultLibraryView,
        openLibraryProjects: [],
        machine: {},
        usage: defaultUsageView,
        libraryScripts: false,
        fahrenheit: false,
        repositoryView: "local-work",
        localWork: defaultLocalWorkView,
        pullRequests: defaultPullRequestsView,
        gridColumns: defaultGridColumns,
        skills: defaultSkillsView,
      });
      assert.deepEqual(yield* get(newcomer), defaultPreferences);
    }).pipe(Effect.provide(PreferencesStore.layer.pipe(Layer.provide(upgrade)))),
  ),
);
