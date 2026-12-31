import { randomUUID } from "node:crypto";

import { Effect, Option, Schema, Redacted, Stream } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { makeClient } from "@fleetfrog/protocol/dashboard/clientApi";
import { IssuedGrant } from "@fleetfrog/protocol/dashboard/clientGrants";
import { CodingAgentProgram } from "@fleetfrog/protocol/domain/codingAgent";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { Email } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { recordedEntries } from "../activity/testAuditLog.ts";
import { usageRead } from "../history/testHistory.ts";
import { overlapWrites } from "../persistence/testDatabase.ts";
import { execute, installation, installationWithMachine } from "./testInstallation.ts";

test(
  "one live reader sees only its selected projects, copies and machines until the owner changes access",
  liveEffect(() =>
    Effect.gen(function* () {
      const { signIn, grant, rpc, url, scan, machineId, machines, feed, now } =
        yield* installationWithMachine;

      const owner = yield* signIn("owner");
      const { client } = yield* grant(owner, "edit");
      const project = randomUUID();
      const other = randomUUID();

      const create = (projectId: string, name: string) =>
        execute(client, {
          _tag: "Create",
          commandId: randomUUID(),
          projectId,
          name,
        });

      yield* create(project, "Orchard");
      const [paired] = yield* machines.all;
      assert(paired);
      yield* machines.create({
        owner: null,
        purpose: null,
        features: { repositories: true, sessions: true },
        id: MachineId.make(randomUUID()),
        tokenHash: randomUUID(),
        info: paired.info,
        pairedAt: now,
        discoveryRoots: [],
      });

      yield* scan("personal");

      const issue = {
        _tag: "IssueGrant",
        id: randomUUID(),
        label: "Work",
        access: "read",
        projects: [project],
      };

      const result = yield* rpc(owner, issue);
      assert.equal(result.outcome, "Success");
      assert.equal(result.headers.get("cache-control"), "no-store");

      const { id, token } = yield* Schema.decodeUnknownEffect(IssuedGrant)(result.value);

      assert.equal(id, issue.id);
      assert.equal((yield* rpc(owner, issue)).outcome, "Conflict");

      const reader = yield* makeClient({
        url,
        headers: { authorization: "Bearer " + Redacted.value(token) },
      });

      yield* create(other, "Personal");

      const link = (projectId: string, purpose: string) =>
        execute(client, {
          _tag: "Link",
          commandId: randomUUID(),
          projectId,
          linkId: randomUUID(),
          key: "remote:example.test/personal",
          purpose,
        });

      yield* link(other, "Private purpose");
      const onlyOrchard = yield* reader("ReadProjects", {});
      assert.match(onlyOrchard, {
        projects: [{ name: "Orchard" }],
        machines: [],
        repositories: [],
      });
      assert.deepEqual(yield* reader("ReadMachines", {}), []);
      assert.equal((yield* Effect.flip(reader("Usage", usageRead)))._tag, "Denied");
      assert.equal(
        (yield* Effect.flip(
          execute(reader, {
            _tag: "Create",
            commandId: randomUUID(),
            projectId: randomUUID(),
            name: "Extra",
          }),
        ))._tag,
        "Denied",
      );
      yield* link(project, "API");
      const shared = yield* reader("ReadProjects", {});
      assert.match(shared, {
        projects: [{ projectId: project, links: [{ purpose: "API", copies: [{ machineId }] }] }],
        machines: [{ machineId }],
        repositories: [{ key: "remote:example.test/personal" }],
      });
      const links = [{ name: "Monitoring", address: "https://monitor.example.test" }];
      const programs = [CodingAgentProgram.cases.NotInstalled.make({ tool: "pi" })];
      yield* machines.setLinks({ machineId, links });
      yield* machines.recordCodingAgents({ machineId, programs });
      yield* feed.invalidate;
      const visible = yield* reader("ReadMachines", {});
      assert.match(visible, [
        {
          machineId,
          links,
          codingAgents: programs,
          connection: { _tag: "Offline" },
          system: { cpu: {} },
        },
      ]);
      assert.equal(visible.length, 1);
      assert.equal((yield* client("ReadMachines", {})).length, 2);

      const { info } = yield* machines.find(machineId);
      yield* machines.recordConnection({
        machineId,
        info: { ...info, supports: ["repositories"] },
      });
      yield* feed.invalidate;
      const [withoutSessions] = yield* reader("ReadMachines", {});
      assert(withoutSessions && !("codingAgents" in withoutSessions));
      yield* machines.recordConnection({ machineId, info });
      yield* feed.invalidate;
      assert.notContains(JSON.stringify(shared), "Private purpose");
      yield* scan("personal", "Archive");
      assert.match(yield* reader("ReadProjects", {}), {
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

      const deliveries = yield* reader("WatchProjects", {}).pipe(
        Stream.take(2),
        Stream.zipWithIndex,
        Stream.mapEffect(
          Effect.fnUntraced(function* ([snapshot, index]) {
            assert.equal(snapshot.directory, null);

            if (index === 0) {
              assert.equal((yield* rpc(owner, update)).outcome, "Success");
            }

            return snapshot.projects.map((item) => item.projectId);
          }),
        ),
        Stream.runCollect,
      );

      assert.deepEqual(deliveries, [[project], [other]]);
      assert.match(yield* reader("ReadProjects", {}), { projects: [{ projectId: other }] });
      assert.equal(
        (yield* rpc(owner, { ...update, projects: "all", historyRead: true })).outcome,
        "Conflict",
      );
      assert.equal((yield* Effect.flip(reader("Usage", usageRead)))._tag, "Denied");
      assert.match(yield* reader("ReadProjects", {}), { projects: [{ projectId: other }] });
      assert.equal((yield* rpc(owner, { _tag: "Revoke", revision: 2, id })).outcome, "Success");
      assert.equal((yield* Effect.flip(reader("ReadProjects", {})))._tag, "Denied");
      assert.equal((yield* Effect.flip(reader("ReadMachines", {})))._tag, "Denied");
    }),
  ),
);

test(
  "only the owner can issue or change a named reader",
  liveEffect(() =>
    Effect.gen(function* () {
      const { signIn, grant, rpc } = yield* installation;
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

      yield* execute(editor.client, create);

      const issue = {
        _tag: "IssueGrant",
        id: randomUUID(),
        label: "Gardener",
        access: "read",
        projects: [projectId],
      };

      const list = { _tag: "ListGrants" };
      const send = (body: unknown) => rpc(owner, body);

      for (const invalid of [
        { ...issue, id: undefined },
        { ...issue, projects: undefined },
        { ...issue, projects: [] },
        { ...issue, projects: null },
        { ...issue, projects: [projectId, projectId] },
        { ...issue, projects: [projectId.toUpperCase()] },
        { ...issue, label: "   " },
        { ...issue, access: undefined },
        { ...issue, historyRead: true },
      ]) {
        assert.equal((yield* send(invalid)).outcome, "Defect");
      }

      assert.equal((yield* send({ ...issue, access: "edit" })).outcome, "InvalidSelection");
      assert.equal((yield* rpc(other, issue)).outcome, "InvalidSelection");
      assert.equal((yield* rpc(owner, issue, randomUUID())).outcome, "Denied");

      const mixed = yield* rpc(owner, issue, undefined, "Bearer " + editor.env.FLEETFROG_TOKEN);

      assert.equal(mixed.outcome, "Denied");
      const issued = yield* send({ ...issue, projects: "all" });
      assert.equal(issued.outcome, "Success");

      const { id } = yield* Schema.decodeUnknownEffect(IssuedGrant)(issued.value);

      const edit = {
        _tag: "Update",
        id,
        label: "Laptop",
        revision: 1,
        projects: [projectId],
        historyRead: false,
      };

      assert.equal((yield* rpc(other, edit)).outcome, "Conflict");
      const separate = { ...issue, projects: "all", label: "Other reader" };
      assert.equal((yield* rpc(other, separate)).outcome, "Success");
      assert.equal((yield* send({ ...edit, id: editor.id })).outcome, "InvalidSelection");
      assert.equal((yield* send(edit)).outcome, "Success");

      const listed = yield* send(list);
      assert.equal(listed.outcome, "Success");

      const expected = [
        {
          id: editor.id,
          access: "edit",
          label: "Test client",
          projects: "all",
          historyRead: false,
          revision: 1,
          signedIn: null,
        },
        {
          id,
          access: "read",
          label: "Laptop",
          projects: [projectId],
          historyRead: false,
          revision: 2,
          signedIn: null,
          lastUsedAt: null,
        },
      ];

      assert.match(
        listed.value,
        expected.toSorted((a, b) => (a.id < b.id ? -1 : 1)),
      );
      const revoke = { _tag: "Revoke", id, revision: 1 };
      assert.equal((yield* send(revoke)).outcome, "Conflict");
      assert.equal((yield* send({ ...revoke, revision: 2 })).outcome, "Success");
      const remaining = yield* send(list);
      assert.match(remaining.value, [expected[0]]);
      const independent = yield* rpc(other, list);
      assert.match(independent.value, [
        { id, label: separate.label, projects: "all", revision: 1, historyRead: false },
      ]);
    }),
  ),
);

test(
  "a waiting edit cannot overwrite another change",
  liveEffect(() =>
    Effect.gen(function* () {
      const { signIn, grant, rpc, database } = yield* installation;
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

      const send = (revision: number) => rpc(owner, { ...change, revision });

      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;

        const [, stale] = yield* overlapWrites(
          sql`update project_grants set revision=revision+1 where id=${id}`,
          send(1),
        );

        assert.equal(stale.outcome, "Conflict");
        assert.equal((yield* Effect.flip(client("Usage", usageRead)))._tag, "Denied");
        assert.equal((yield* send(2)).outcome, "Success");
        assert.match(yield* client("Usage", usageRead), { groups: [], uncounted: 0 });

        const [, denied] = yield* overlapWrites(
          sql`update project_grants set history_read=false,revision=revision+1 where id=${id}`,
          Effect.flip(client("Usage", usageRead)),
        );

        assert.equal(denied._tag, "Denied");
      }).pipe(Effect.provide(database));
    }),
  ),
);

test(
  "a client an earlier version stored without a name can be named or revoked",
  liveEffect(() =>
    Effect.gen(function* () {
      const { signIn, grant, rpc, sql } = yield* installation;
      const owner = yield* signIn("owner");
      const named = yield* grant(owner, "edit");
      const revoked = yield* grant(owner, "read");
      yield* sql`update project_grants set label=null`;

      const update = {
        _tag: "Update",
        id: named.id,
        revision: 1,
        label: "Laptop",
        projects: "all",
        historyRead: false,
      };

      assert.equal((yield* rpc(owner, update)).outcome, "Success");
      const revoke = { _tag: "Revoke", id: revoked.id, revision: 1 };
      assert.equal((yield* rpc(owner, revoke)).outcome, "Success");

      const entries = yield* recordedEntries(sql, ["Clients"]);
      assert.deepEqual(
        entries.slice(-2).map(({ event, detail }) => [event._tag, detail]),
        [
          ["ClientChanged", { name: "Laptop" }],
          ["ClientRevoked", {}],
        ],
      );
    }),
  ),
);

test(
  "a reader can retain a deleted project's history but cannot add it back",
  liveEffect(() =>
    Effect.gen(function* () {
      const { rpc, signIn, sql } = yield* installation;
      const owner = yield* signIn("owner");
      const current = randomUUID();
      const deleted = randomUUID();

      for (const projectId of [current, deleted]) {
        assert.equal(
          (yield* rpc(owner, {
            _tag: "Create",
            projectId,
            name: "Orchard",
            commandId: randomUUID(),
          })).outcome,
          "Success",
        );
      }

      const issue = {
        _tag: "IssueGrant",
        id: randomUUID(),
        access: "read",
        projects: [current, deleted],
        label: "Client",
      };

      assert.equal((yield* rpc(owner, issue)).outcome, "Success");
      assert.equal(
        (yield* rpc(owner, {
          _tag: "Delete",
          projectId: deleted,
          commandId: randomUUID(),
          revision: 1,
        })).outcome,
        "Success",
      );

      const update = {
        _tag: "Update",
        id: issue.id,
        label: "Renamed",
        projects: issue.projects,
        revision: 1,
        historyRead: false,
      };

      assert.equal((yield* rpc(owner, update)).outcome, "Success");
      assert.equal(
        (yield* rpc(owner, { ...update, revision: 2, projects: [current] })).outcome,
        "Success",
      );

      const entries = yield* recordedEntries(sql, ["Clients"]);
      assert.deepEqual(
        entries.map(({ detail }) => detail),
        [
          { name: "Client" },
          { name: "Renamed", previousName: "Client" },
          { name: "Renamed", projectsChanged: true },
        ],
      );
      assert.equal((yield* rpc(owner, { ...update, revision: 3 })).outcome, "InvalidSelection");
    }),
  ),
);

test(
  "a client shows archived copies while its owner is an admin, and its open watch ends when they stop being one",
  liveEffect(() =>
    Effect.gen(function* () {
      const { signIn, grant, scan, users } = yield* installationWithMachine;
      yield* signIn("owner");
      const { client } = yield* grant(yield* signIn("gardener"), "edit");
      const projectId = randomUUID();
      const ids = () => ({ projectId, commandId: randomUUID() });
      const email = Email.make("gardener@example.test");
      yield* scan("orchard", "Archive");
      yield* execute(client, { _tag: "Create", ...ids(), name: "Orchard" });
      yield* execute(client, {
        _tag: "Link",
        ...ids(),
        linkId: randomUUID(),
        key: "remote:example.test/orchard",
        purpose: "",
      });

      const watchEnd = yield* client("WatchProjects", {}).pipe(
        Stream.runForEach((seen) =>
          Effect.gen(function* () {
            assert.match(seen, { projects: [{ links: [{ copies: [{ archived: true }] }] }] });
            const gardener = Option.getOrThrow(yield* users.findByEmail(email));
            yield* users.update({
              userId: gardener.id,
              email,
              displayName: gardener.displayName,
              role: "user",
              actorId: null,
            });
            yield* execute(client, { _tag: "Rename", ...ids(), revision: 2, name: "Plot" });
          }),
        ),
        Effect.flip,
      );

      assert.equal(watchEnd._tag, "Denied");
      const hidden = { projects: [{ name: "Plot", links: [{ copies: [] }] }] };
      assert.match(yield* client("ReadProjects", {}), hidden);
      assert.match(yield* client("WatchProjects", {}).pipe(Stream.runHead), { value: hidden });
    }),
  ),
);

test(
  "a client's last use is recorded once every few minutes, without waiting for a change to that client",
  liveEffect(() =>
    Effect.gen(function* () {
      const { signIn, grant, sql } = yield* installation;
      const owner = yield* signIn("owner");
      const { id, client } = yield* grant(owner, "read");

      const recorded = sql`select last_used_at::text as at from project_grants where id=${id}`.pipe(
        Effect.map(([row]) => row?.["at"] ?? null),
      );

      const usedAgo = (minutes: number) =>
        sql`update project_grants set last_used_at=now() - ${minutes} * interval '1 minute' where id=${id}`.pipe(
          Effect.andThen(recorded),
        );

      assert.equal(yield* recorded, null);
      yield* client("ReadProjects", {});
      assert.notEqual(yield* recorded, null);

      const recent = yield* usedAgo(4);
      yield* client("ReadProjects", {});
      assert.equal(yield* recorded, recent);

      const earlier = yield* usedAgo(6);
      yield* sql.withTransaction(
        sql`select 1 from project_grants where id=${id} for share`.pipe(
          Effect.andThen(client("ReadProjects", {}).pipe(Effect.timeout("5 seconds"))),
        ),
      );
      assert.equal(yield* recorded, earlier);

      yield* client("ReadProjects", {});
      assert.notEqual(yield* recorded, earlier);
    }),
  ),
);
