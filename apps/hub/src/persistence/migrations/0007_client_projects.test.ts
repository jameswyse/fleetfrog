import { randomUUID } from "node:crypto";

import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { SessionId } from "@fleetfrog/protocol/domain/history";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { AuditLog } from "../../activity/auditLog.ts";
import { listGrants } from "../../client/clientGrants.ts";
import { moveSession, purgeSession } from "../../history/manageHistory.ts";
import { readSession } from "../../history/readHistory.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const grant = randomUUID();
const project = randomUUID();
const assigned = randomUUID();
const session = SessionId.make(randomUUID());

const upgrade = upgradedTestDatabase(
  "0007_client_projects",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;
    yield* sql`insert into project_grants(id,owner,token_hash,access,history_read)
      values (${grant},${owner},${randomUUID()},'read',true)`;
    yield* sql`insert into history_sessions(owner,session,project,assigned_project,source,machine,events,target)
      values (${owner},${session},${project},${assigned},${randomUUID()},'workshop',1,1)`;
    yield* sql`insert into history_events(owner,session,ordinal,kind,body,details)
      values (${owner},${session},0,'session','/pond',
        '{"kind":"session","at":null,"turn":null,"model":null}')`;
  }),
);

test(
  "upgrade keeps owner-wide clients and protects both known projects of an earlier move",
  liveEffect(() =>
    Effect.gen(function* () {
      assert.deepEqual(yield* listGrants(owner), [
        {
          id: grant,
          label: null,
          access: "read",
          historyRead: true,
          settingsWrite: false,
          containersRead: false,
          containerControl: false,
          containerCleanup: false,
          skillsEdit: false,
          fleetActions: false,
          signedIn: null,
          lastUsedAt: null,
          revision: 1,
          projects: "all",
        },
      ]);
      const read = { session } as const;
      assert.equal(
        (yield* Effect.flip(readSession({ owner, projects: [assigned] }, read)))._tag,
        "Denied",
      );
      assert.equal(
        (yield* Effect.flip(readSession({ owner, projects: [project] }, read)))._tag,
        "Denied",
      );
      assert.match(yield* readSession({ owner, projects: [assigned, project] }, read), {
        session: { project: assigned, matchedProject: project },
        events: [{ event: { body: "/pond" } }],
      });
      yield* moveSession(owner, { session, from: assigned, project });
      assert.equal(
        (yield* Effect.flip(readSession({ owner, projects: [project] }, read)))._tag,
        "Denied",
      );
      yield* purgeSession(owner, { session, otherCopies: 0 });
      const sql = yield* SqlClient.SqlClient;
      assert.deepEqual(
        yield* sql`select previous_projects from history_sessions where session=${session}`,
        [{ previous_projects: [] }],
      );
    }).pipe(Effect.provide(AuditLog.layer.pipe(Layer.provideMerge(upgrade)))),
  ),
);
