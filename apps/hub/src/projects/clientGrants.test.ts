import { randomUUID } from "node:crypto";

import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { IssuedGrant } from "@fleetfrog/protocol/dashboard/clientGrants";
import { projectClient } from "@fleetfrog/protocol/projects";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { overlapWrites } from "../persistence/testDatabase.ts";
import { installation, installationWithMachine } from "./installation.testSupport.ts";

const endpoint = "/rpc/projects/grants";

test(
  "one live reader sees only its selected projects, copies and machines until the owner changes access",
  liveEffect(() =>
    Effect.gen(function* () {
      const { signIn, grant, post, url, scan, machineId } = yield* installationWithMachine;
      const owner = yield* signIn("owner");
      const { client } = yield* grant(owner, "edit");
      const project = randomUUID();
      const other = randomUUID();

      const create = (projectId: string, name: string) =>
        client.execute({
          _tag: "Create",
          commandId: randomUUID(),
          projectId,
          name,
        });

      yield* create(project, "Orchard");
      yield* scan("personal");
      const issue = { _tag: "IssueReader", id: randomUUID(), label: "Work", projects: [project] };
      const result = yield* post(endpoint, owner, issue);
      assert.equal(result.status, 200);
      assert.equal(result.headers.get("cache-control"), "no-store");

      const { id, token } = yield* Schema.decodeUnknownEffect(IssuedGrant)(
        yield* Effect.promise(() => result.json()),
      );

      assert.equal(id, issue.id);
      assert.equal((yield* post(endpoint, owner, issue)).status, 409);
      const reader = projectClient({ url, token });
      yield* create(other, "Personal");

      const link = (projectId: string, purpose: string) =>
        client.execute({
          _tag: "Link",
          commandId: randomUUID(),
          projectId,
          linkId: randomUUID(),
          key: "remote:example.test/personal",
          purpose,
        });

      yield* link(other, "Private purpose");
      const onlyOrchard = yield* reader.read;
      assert.match(onlyOrchard, {
        projects: [{ name: "Orchard" }],
        machines: [],
        repositories: [],
      });
      assert.equal((yield* Effect.flip(reader.historyUsage())).reason, "Denied");
      assert.equal(
        (yield* Effect.flip(
          reader.execute({
            _tag: "Create",
            commandId: randomUUID(),
            projectId: randomUUID(),
            name: "Extra",
          }),
        )).reason,
        "Denied",
      );
      yield* link(project, "API");
      const shared = yield* reader.read;
      assert.match(shared, {
        projects: [{ projectId: project, links: [{ purpose: "API", copies: [{ machineId }] }] }],
        machines: [{ machineId }],
        repositories: [{ key: "remote:example.test/personal" }],
      });
      assert.notContains(JSON.stringify(shared), "Private purpose");
      yield* scan("personal", "Archive");
      assert.match(yield* reader.read, {
        projects: [{ projectId: project, links: [{ copies: [{ archived: true, machineId }] }] }],
        repositories: [{ key: "remote:example.test/personal", label: "personal" }],
      });

      const update = {
        _tag: "Update",
        id,
        revision: 1,
        label: "Work",
        projects: [other],
        historyRead: false,
      };

      assert.equal((yield* post(endpoint, owner, update)).status, 200);
      assert.match(yield* reader.read, { projects: [{ projectId: other }] });
      assert.equal(
        (yield* post(endpoint, owner, { ...update, projects: "all", historyRead: true })).status,
        409,
      );
      assert.equal((yield* Effect.flip(reader.historyUsage())).reason, "Denied");
      assert.match(yield* reader.read, { projects: [{ projectId: other }] });
      assert.equal((yield* post(endpoint, owner, { _tag: "Revoke", id, revision: 2 })).status, 200);
      assert.equal((yield* Effect.flip(reader.read)).reason, "Denied");
    }),
  ),
);

test(
  "only the owner can issue or widen a named reader and history requires a revision check",
  liveEffect(() =>
    Effect.gen(function* () {
      const { signIn, grant, post, url } = yield* installation;
      const owner = yield* signIn("owner");
      const other = yield* signIn("other");
      const editor = yield* grant(owner, "edit");
      const projectId = randomUUID();

      const create = {
        _tag: "Create",
        projectId,
        commandId: randomUUID(),
        name: "Garden",
      } as const;

      yield* editor.client.execute(create);

      const issue = {
        _tag: "IssueReader",
        id: randomUUID(),
        label: "Gardener",
        projects: [projectId],
      };

      const list = { _tag: "List" };
      const send = (body: unknown) => post(endpoint, owner, body);

      for (const invalid of [
        { ...issue, id: undefined },
        { ...issue, projects: undefined },
        { ...issue, projects: [] },
        { ...issue, projects: null },
        { ...issue, projects: [projectId, projectId] },
        { ...issue, projects: [projectId.toUpperCase()] },
        { ...issue, label: "   " },
        { ...issue, access: "edit" },
        { ...issue, historyRead: true },
        { access: "read" },
        { list: true },
        { revoke: issue.id },
        { _tag: "IssueAll", access: "read", projects: [] },
      ]) {
        assert.equal((yield* send(invalid)).status, 400);
      }

      assert.equal((yield* post(endpoint, other, issue)).status, 403);
      assert.equal((yield* post(endpoint, owner, issue, randomUUID())).status, 403);

      const mixed = yield* Effect.promise((signal) =>
        fetch(url + endpoint, {
          method: "POST",
          signal,
          headers: {
            cookie: owner,
            authorization: "Bearer " + editor.env.FLEETFROG_PROJECTS_TOKEN,
            "content-type": "application/json",
          },
          body: JSON.stringify(issue),
        }),
      );

      assert.equal(mixed.status, 403);
      const issued = yield* send({ ...issue, projects: "all" });
      assert.equal(issued.status, 200);

      const { id } = yield* Schema.decodeUnknownEffect(IssuedGrant)(
        yield* Effect.promise(() => issued.json()),
      );

      const edit = {
        _tag: "Update",
        id,
        label: "Laptop",
        revision: 1,
        projects: [projectId],
        historyRead: false,
      };

      assert.equal((yield* post(endpoint, other, edit)).status, 409);
      const separate = { ...issue, projects: "all", label: "Other reader" };
      assert.equal((yield* post(endpoint, other, separate)).status, 200);
      assert.equal((yield* send({ ...edit, id: editor.id })).status, 400);
      assert.equal((yield* send(edit)).status, 200);
      const permit = { _tag: "Permit", grant: id, read: true };
      assert.equal((yield* post("/rpc/history", owner, permit)).status, 403);

      const listed = yield* send(list);
      assert.equal(listed.status, 200);

      const expected = [
        {
          id: editor.id,
          access: "edit",
          label: null,
          projects: "all",
          historyRead: false,
          revision: 1,
        },
        {
          id,
          access: "read",
          label: "Laptop",
          projects: [projectId],
          historyRead: false,
          revision: 2,
        },
      ];

      assert.deepEqual(
        yield* Effect.promise(() => listed.json()),
        expected.toSorted((a, b) => (a.id < b.id ? -1 : 1)),
      );
      const revoke = { _tag: "Revoke", id, revision: 1 };
      assert.equal((yield* send(revoke)).status, 409);
      assert.equal((yield* send({ ...revoke, revision: 2 })).status, 200);
      const remaining = yield* send(list);
      assert.deepEqual(yield* Effect.promise(() => remaining.json()), [expected[0]]);
      const independent = yield* post(endpoint, other, list);
      assert.match(yield* Effect.promise(() => independent.json()), [
        { id, label: separate.label, projects: "all", revision: 1, historyRead: false },
      ]);
    }),
  ),
);

test(
  "a waiting edit cannot overwrite another change or grant history in quarantine",
  liveEffect(() =>
    Effect.gen(function* () {
      const { signIn, grant, post, database } = yield* installation;
      const owner = yield* signIn("owner");
      const { id, client } = yield* grant(owner, "read");

      const change = {
        _tag: "Update",
        id,
        revision: 1,
        historyRead: true,
        label: "Study",
        projects: "all",
      };

      const send = (revision: number, historyRead: boolean) =>
        post(endpoint, owner, { ...change, revision, historyRead });

      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;

        const [, stale] = yield* overlapWrites(
          sql`update project_grants set revision=revision+1 where id=${id}`,
          send(1, true),
        );

        assert.equal(stale.status, 409);
        assert.equal((yield* Effect.flip(client.historyUsage())).reason, "Denied");
        yield* sql`update history_access set quarantined=true`;
        assert.equal((yield* send(2, true)).status, 403);
        assert.equal((yield* send(2, false)).status, 200);
        yield* sql`update history_access set quarantined=false`;
        assert.equal((yield* send(3, true)).status, 200);
        assert.deepEqual(yield* client.historyUsage(), []);

        const [, denied] = yield* overlapWrites(
          sql`update project_grants set history_read=false,revision=revision+1 where id=${id}`,
          Effect.flip(client.historyUsage()),
        );

        assert.equal(denied.reason, "Denied");
      }).pipe(Effect.provide(database));
    }),
  ),
);
