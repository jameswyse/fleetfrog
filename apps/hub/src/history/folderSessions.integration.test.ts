import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import { Email } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { folderSessions, withFolderSessions } from "./folderSessions.ts";
import { sessionLibrary, workshop } from "./testSessions.ts";

import type { LocalWorkRow } from "@fleetfrog/protocol/dashboard/localWork";

test(
  "only a checked out folder gets the viewer's last session on that machine",
  liveEffect(() =>
    Effect.gen(function* () {
      const { account, record, database, users } = yield* sessionLibrary;

      const other = yield* users.create({
        email: Email.make("other@example.test"),
        displayName: "Other",
        role: "user",
        passwordHash: null,
      });

      const [, latest] = yield* record([
        { at: "2026-09-01T00:00:00Z" },
        { at: "2026-09-02T00:00:00Z", tool: "claude-code" },
        { at: "2026-09-03T00:00:00Z", machine: randomUUID() },
        { at: "2026-09-04T00:00:00Z", owner: other.id },
      ]);

      assert(latest);

      const row: LocalWorkRow = {
        repository: RepositoryKey.make("remote:example.test/pond"),
        label: "pond",
        machine: MachineId.make(workshop),
        path: "/pond",
        branch: "work",
        kind: "checkout",
        changes: 1,
        ahead: 0,
        upstream: null,
        stashes: 0,
        lastSession: null,
      };

      const result = yield* SqlClient.SqlClient.use((sql) =>
        withFolderSessions(sql, account, {
          rows: [
            row,
            { ...row, path: "/pond/child" },
            { ...row, kind: "parked" },
            { ...row, kind: "stashes" },
          ],
          counts: { all: 4, changes: 2, push: 1, untracked: 0, stashes: 1, cleanup: 0, hidden: 0 },
          warnings: [],
        }),
      ).pipe(Effect.provide(database));

      assert.deepEqual(
        result.rows.map(({ lastSession }) => lastSession?.session ?? null),
        [latest, null, null, null],
      );
      assert.equal(result.rows[0]?.lastSession?.tool, "claude-code");
    }),
  ),
);

test(
  "a project-limited client gets the latest session it can read in the checkout",
  liveEffect(() =>
    Effect.gen(function* () {
      const { account, record, database, project, otherProject } = yield* sessionLibrary;

      const [visible, hidden] = yield* record([
        { at: "2026-09-01T00:00:00Z" },
        { at: "2026-09-02T00:00:00Z", project: otherProject },
      ]);

      const forProjects = (projects: readonly [string, ...string[]]) =>
        SqlClient.SqlClient.use((sql) =>
          folderSessions(sql, { owner: account, projects }, [
            { machine: MachineId.make(workshop), path: "/pond" },
          ]),
        ).pipe(Effect.provide(database));

      assert.equal((yield* forProjects([project]))[0]?.session, visible);
      assert.equal((yield* forProjects([otherProject]))[0]?.session, hidden);
      assert.deepEqual(yield* forProjects([randomUUID()]), []);
    }),
  ),
);
