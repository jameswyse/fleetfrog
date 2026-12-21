import { randomUUID } from "node:crypto";

import { DateTime, Effect, Layer, SubscriptionRef } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import {
  RepositoryGroupId,
  type RepositoryLayout,
} from "@fleetfrog/protocol/domain/repositoryLayout";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { ActivityStore } from "../../activity/activityStore.ts";
import { MachineStore } from "../../machines/machineStore.ts";
import { IntegrationsStore } from "../../settings/integrationsStore.ts";
import { RepositoryLayoutStore } from "../../settings/repositoryLayoutStore.ts";
import { upgradedTestDatabase } from "./upgradedTestDatabase.ts";

const owner = UserId.make(randomUUID());

const folder = {
  machineId: MachineId.make(randomUUID()),
  machineName: "Studio",
  path: "/src/ProjectFolderCreated",
};

const paired = {
  _tag: "MachinePaired",
  machineId: folder.machineId,
  machineName: "Studio\0Mini",
} as const;

const integrations = { t3Code: { enabled: true, discoverProjects: false } };
const previousSettings = { t3Code: { ...integrations.t3Code, projectAppearance: true } };

const layout: RepositoryLayout = {
  sort: "updated",
  groupByOwner: true,
  pinned: [RepositoryKey.make("remote:github.com/acme/shop")],
  groups: [
    {
      id: RepositoryGroupId.make(randomUUID()),
      name: "Work",
      repositories: [RepositoryKey.make("remote:github.com/acme/api")],
    },
  ],
  collapsed: ["Work"],
};

const project = {
  id: "app",
  title: "App\0Studio",
  path: "/src/app",
  icon: { _tag: "Emoji", emoji: "🐸" },
  autoPull: false,
  updatedAt: DateTime.makeUnsafe("2026-01-01T00:00:00.000Z"),
} as const;

const status = {
  database: "/studio/state.sqlite",
  server: null,
  providers: [],
  reading: {
    _tag: "Read",
    schema: { migration: 98, name: "ActiveShellIndexIndexes" },
    projects: [project],
    threads: [],
    threadCount: 0,
    unreadRecords: 0,
  },
} as const;

const upgrade = upgradedTestDatabase(
  "0009_repositories",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    const info = {
      hostname: "studio",
      prettyName: null,
      platform: "darwin",
      homeDirectory: "/studio",
      agentVersion: "0.9.0",
      githubCli: { _tag: "Unavailable", reason: "" },
    };

    yield* sql`insert into machines(id,token_hash,info_json,discovery_roots_json,paired_at,t3code_json)
      values (${folder.machineId},'hash',${JSON.stringify(info)},'[]','2026-01-01T00:00:00.000Z',${JSON.stringify(status)})`;
    yield* sql`insert into users(id,email,display_name,role,created_at,project_layout_json,project_layout_revision)
      values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z',${JSON.stringify(layout)},7)`;
    yield* sql`insert into settings(id,polling_json,integrations_json,open_project_layout_json,open_project_layout_revision)
      values (1,'{}',${JSON.stringify(previousSettings)},
        ${JSON.stringify({ ...layout, sort: "name" })},3)`;
    yield* sql`insert into hub_events(at,event_json) values
      ('2025-12-31T00:00:00.000Z', ${JSON.stringify({ _tag: "IntegrationsChanged", integrations: previousSettings })}),
      ('2026-01-01T00:00:00.000Z', ${JSON.stringify(paired)}),
      ('2026-01-02T00:00:00.000Z', ${JSON.stringify({ _tag: "ProjectFolderCreated", ...folder })})`;
  }),
);

const stores = Layer.mergeAll(
  MachineStore.layer,
  RepositoryLayoutStore.layer,
  ActivityStore.layer,
  IntegrationsStore.layer,
).pipe(Layer.provideMerge(upgrade));

test(
  "keeps open and signed-in repository layouts, T3 discovery and folder activity on upgrade",
  liveEffect(() =>
    Effect.gen(function* () {
      const layouts = yield* RepositoryLayoutStore;
      assert.deepEqual(yield* layouts.get(owner), { layout, revision: 7 });
      assert.deepEqual(yield* layouts.get(null), {
        layout: { ...layout, sort: "name" },
        revision: 3,
      });
      const settings = yield* IntegrationsStore;
      assert.deepEqual(yield* SubscriptionRef.get(settings.settings), integrations);
      const sql = yield* SqlClient.SqlClient;
      assert.deepEqual(
        yield* sql`select id from hub_events where event_json like '%"projectAppearance"%'
        union all select id from settings where integrations_json like '%"projectAppearance"%'`,
        [],
      );
      const activity = yield* ActivityStore;

      const {
        entries: [entry, connection, change],
      } = yield* activity.activity({
        filter: { machineIds: [], repositoryKeys: [], outcomes: [] },
        limit: 3,
      });

      assert(change?._tag === "Event");
      assert.deepEqual(change.event, { _tag: "IntegrationsChanged", integrations });
      assert(connection?._tag === "Event");
      assert.deepEqual(connection.event, paired);
      assert(entry?._tag === "Event");
      assert.deepEqual(entry.event, { _tag: "RepositoryFolderCreated", ...folder });
    }).pipe(Effect.provide(stores)),
  ),
);

test(
  "keeps T3 project paths and titles without icons on upgrade and later reports from older agents",
  liveEffect(() =>
    Effect.gen(function* () {
      const machines = yield* MachineStore;
      const machineId = folder.machineId;

      const expected = {
        ...status,
        reading: { ...status.reading, projects: [{ ...project, icon: null }] },
      };

      assert.deepEqual((yield* machines.find(machineId)).t3Code, expected);

      yield* machines.recordT3Code({
        machineId,
        status: { ...status, database: "/new/state.sqlite" },
      });
      assert.deepEqual((yield* machines.find(machineId)).t3Code, {
        ...expected,
        database: "/new/state.sqlite",
      });
    }).pipe(Effect.provide(stores)),
  ),
);
