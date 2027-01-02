import { randomUUID } from "node:crypto";

import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { MachineId } from "@fleetfrog/protocol/domain/machine";
import {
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

import { MachineStore } from "../../machines/machineStore.ts";
import { PreferencesStore } from "../../settings/preferencesStore.ts";
import {
  upgradedFleetView,
  upgradedProjectsView,
  upgradedTestDatabase,
} from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const stored = JSON.stringify({ colorScheme: "dark", blurPersonal: true });

const machineId = MachineId.make(randomUUID());

const info = JSON.stringify({
  hostname: "studio",
  prettyName: null,
  platform: "linux",
  homeDirectory: "/home/dev",
  agentVersion: "1.0.0",
  agentRuntime: "rust",
  githubCli: { _tag: "Unavailable", reason: "" },
  system: null,
});

const upgrade = upgradedTestDatabase(
  "0019_machineGroups",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users (id, email, display_name, role, created_at, preferences_json)
      values (${owner}, 'owner@example.test', 'Owner', 'admin', '2026-01-01T00:00:00.000Z', ${stored})`;
    yield* sql`insert into settings (id, open_preferences_json) values (1, ${stored})`;
    yield* sql`insert into machines (id, token_hash, info_json, discovery_roots_json, paired_at)
      values (${machineId}, ${machineId}, ${info}, '[]', '2026-01-01T00:00:00.000Z')`;
  }),
);

test(
  "an upgrade keeps saved preferences and machines, with the default Fleet view and no groups",
  testEffect(() =>
    Effect.gen(function* () {
      const preferences = yield* PreferencesStore;

      const expected = {
        colorScheme: "dark",
        blurPersonal: true,
        fleet: upgradedFleetView,
        machine: {},
        projects: upgradedProjectsView,
        sessions: defaultSessionsView,
        library: defaultLibraryView,
        openLibraryProjects: [],
        usage: defaultUsageView,
        libraryScripts: false,
        fahrenheit: false,
        repositoryView: "local-work",
        localWork: defaultLocalWorkView,
        pullRequests: defaultPullRequestsView,
        gridColumns: defaultGridColumns,
        skills: defaultSkillsView,
      };

      assert.deepEqual<unknown>(yield* preferences.get(owner), expected);
      assert.deepEqual<unknown>(yield* preferences.get(null), expected);

      const machines = yield* MachineStore.use(({ all }) => all);

      assert.deepEqual(
        machines.map(({ id, groupId }) => ({ id, groupId })),
        [{ id: machineId, groupId: null }],
      );
    }).pipe(
      Effect.provide(
        Layer.merge(PreferencesStore.layer, MachineStore.layer).pipe(Layer.provide(upgrade)),
      ),
    ),
  ),
);
