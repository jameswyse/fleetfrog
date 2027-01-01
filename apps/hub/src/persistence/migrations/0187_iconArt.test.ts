import { randomUUID } from "node:crypto";

import { Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { UserId } from "@fleetfrog/protocol/domain/user";
import { ProjectCommand } from "@fleetfrog/protocol/projects";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { MachineGroupStore } from "../../machines/machineGroupStore.ts";
import { readDirectory } from "../../projects/projectDirectory.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const project = randomUUID();
const group = randomUUID();
const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABAAg==";

const pending = {
  _tag: "Create",
  commandId: randomUUID(),
  projectId: project,
  name: "Garden",
  appearance: { icon: png, groupId: group, revision: 0 },
};

const upgrade = upgradedTestDatabase(
  "0187_iconArt",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at) values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;
    yield* sql`insert into machine_groups(id,name,icon) values (${group},'Storage','server')`;
    yield* sql`insert into directory_groups(owner,id,name,icon) values (${owner},${group},'Home',${png})`;
    yield* sql`insert into projects(owner,project_id,pending,attempt) values (${owner},${project},${JSON.stringify(pending)},${randomUUID()})`;
    yield* sql`insert into project_appearance(owner,project_id,group_id,icon) values (${owner},${project},${group},'leaf')`;
  }),
);

test(
  "icon upgrade preserves symbols, pictures and pending project edits",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      assert.match(yield* readDirectory(owner), {
        groups: [{ icon: png }],
        appearances: [{ icon: "leaf" }],
      });
      const groups = yield* MachineGroupStore;
      assert.match(yield* groups.all, [{ icon: "server" }]);
      const [row] = yield* sql`select pending from projects where project_id=${project}`;
      assert.deepEqual<unknown>(
        yield* Schema.decodeUnknownEffect(Schema.fromJsonString(ProjectCommand))(row?.pending),
        pending,
      );
    }).pipe(Effect.provide(MachineGroupStore.layer.pipe(Layer.provideMerge(upgrade)))),
  ),
);
