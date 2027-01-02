import { randomUUID } from "node:crypto";

import { InMemory } from "@alchemy.run/domain/InMemory";
import {
  Cause,
  DateTime,
  Deferred,
  Effect,
  Fiber,
  Layer,
  Logger,
  Schedule,
  Schema,
  Stream,
} from "effect";
import { ClusterError, RunnerAddress } from "effect/cluster";
import { Headers } from "effect/http";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { OwnerProjects } from "@fleetfrog/domain/Project/OwnerProjects.view";
import { Project } from "@fleetfrog/domain/Project/Project.aggregate";
import { Handlers, Projects } from "@fleetfrog/domain/Projects.model";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { AuthSettingsStore } from "../auth/authSettingsStore.ts";
import { usageRead } from "../history/testHistory.ts";
import { overlapWrites } from "../persistence/testDatabase.ts";
import { domainStore } from "../projects/projectStore.ts";
import { testHubConfig } from "../testHubConfig.ts";
import { readSpans, traceReceiver } from "../testTraceReceiver.ts";
import {
  execute,
  installation,
  installationWithMachine,
  installationWithStore,
  machineInstallation,
} from "./testInstallation.ts";

const issueEditor = {
  _tag: "IssueGrant",
  id: randomUUID(),
  label: "Editor",
  access: "edit",
  projects: "all",
};

test(
  "a stale browser cannot read or save using another owner's cookie",
  liveEffect(() =>
    Effect.gen(function* () {
      const { rpc, signIn } = yield* installation;
      const cookie = yield* signIn("other");
      const expected = randomUUID();

      const edit = {
        _tag: "Create",
        projectId: randomUUID(),
        commandId: randomUUID(),
        name: "Orchard",
      };

      for (const body of [{ _tag: "ReadProjects" }, edit]) {
        assert.equal((yield* rpc(cookie, body, expected)).outcome, "Denied");
      }

      assert.equal((yield* rpc(cookie, issueEditor, expected)).outcome, "Denied");

      for (const read of [
        { _tag: "Sessions" },
        { _tag: "Usage", ...usageRead },
        { _tag: "PurgeCount" },
      ]) {
        assert.equal((yield* rpc(cookie, read)).outcome, "Success");
        assert.equal((yield* rpc(cookie, read, expected)).outcome, "Denied");
      }
    }),
  ),
);

test(
  "a late session check cannot put the previous owner's cookie back",
  liveEffect(() =>
    Effect.gen(function* () {
      const { url, signIn } = yield* installation;
      const cookie = yield* signIn("owner");

      const response = yield* Effect.promise((signal) =>
        fetch(`${url}/auth/session`, { headers: { cookie }, signal }),
      );

      assert.match(yield* Effect.promise(() => response.json()), { _tag: "SignedIn" });
      assert.deepEqual(response.headers.getSetCookie(), []);
    }),
  ),
);

test(
  "Projects reports storage outages separately from denied access and logs only the category",
  liveEffect(() => {
    const logs: string[] = [];
    const logger = Logger.layer([Logger.map(Logger.formatJson, (line) => logs.push(line))]);

    return Effect.gen(function* () {
      const { rpc, signIn, database, grant } = yield* installation;
      const cookie = yield* signIn("owner");
      yield* grant(cookie, "edit");

      yield* SqlClient.SqlClient.use((sql) =>
        Effect.gen(function* () {
          yield* sql`alter table project_installation rename to offline_installation`;
          const write = yield* rpc(cookie, issueEditor);
          assert.equal(write.outcome, "StorageUnavailable");
          assert(logs.join("").includes("SqlError"));
          assert.equal((yield* rpc(cookie, { _tag: "ReadProjects" })).outcome, "Success");

          yield* sql`update dashboard_sessions set expires_at = 'private-malformed-row'`;
          assert.equal(
            (yield* rpc(cookie, { _tag: "ReadProjects" })).outcome,
            "StorageUnavailable",
          );
        }),
      ).pipe(Effect.provide(database));

      const entries = logs.join("");
      assert(entries.includes("SchemaError"));
      assert(!entries.includes("private-malformed-row"));
      const token = cookie.slice(cookie.indexOf("=") + 1);
      assert(!entries.includes(token));
    }).pipe(Effect.provide(logger));
  }),
);

test(
  "a dashboard session being revoked cannot issue a new client grant",
  liveEffect(() =>
    Effect.gen(function* () {
      const { rpc, signIn, database } = yield* installation;
      const cookie = yield* signIn("owner");

      const [, reply] = yield* SqlClient.SqlClient.use((sql) =>
        overlapWrites(sql`delete from dashboard_sessions`, rpc(cookie, issueEditor)),
      ).pipe(Effect.provide(database));

      assert.equal(reply.outcome, "Denied");
    }),
  ),
);

test(
  "turning off sign-in takes precedence over a grant waiting on the settings lock",
  liveEffect(() =>
    Effect.gen(function* () {
      const { rpc, signIn, database } = yield* installation;
      const cookie = yield* signIn("owner");

      const [, reply] = yield* SqlClient.SqlClient.use((sql) =>
        overlapWrites(
          sql`lock table settings, users in share row exclusive mode`,
          rpc(cookie, issueEditor),
          sql`delete from dashboard_sessions`,
        ),
      ).pipe(Effect.provide(database));

      assert.equal(reply.outcome, "Denied");
    }),
  ),
);

test(
  "owners can recover grant IDs without tokens and ambiguous requests never issue access",
  liveEffect(() =>
    Effect.gen(function* () {
      const { rpc, signIn, grant } = yield* installation;

      const cookie = yield* signIn("owner");
      const { id } = yield* grant(cookie, "read");
      yield* grant(yield* signIn("other"), "edit");
      assert.equal((yield* rpc(cookie, { ...issueEditor, revoke: id })).outcome, "Defect");
      assert.equal(
        (yield* rpc(cookie, { _tag: "Revoke", revision: 1, id: id.toUpperCase() })).outcome,
        "Defect",
      );
      const response = yield* rpc(cookie, { _tag: "ListGrants" });
      assert.deepEqual(response.value, [
        {
          id,
          access: "read",
          historyRead: false,
          settingsWrite: false,
          containersRead: false,
          containerControl: false,
          containerCleanup: false,
          skillsEdit: false,
          fleetActions: false,
          label: "Test client",
          revision: 1,
          projects: "all",
          signedIn: null,
          lastUsedAt: null,
        },
      ]);
    }),
  ),
);

test(
  "removing an account denies a waiting client edit without deadlocking on its grant",
  liveEffect(() =>
    Effect.gen(function* () {
      const { grant, signIn, database, sessions, users } = yield* installation;
      const cookie = yield* signIn("owner");
      const viewer = yield* sessions.viewer(Headers.fromInput({ cookie }));
      assert(viewer._tag === "SignedIn");
      const { client } = yield* grant(cookie, "edit");
      yield* signIn("admin");

      const [, error] = yield* SqlClient.SqlClient.use((sql) =>
        overlapWrites(
          sql`select id from users where id=${viewer.userId} for update`,
          Effect.flip(
            client("Create", { commandId: randomUUID(), projectId: randomUUID(), name: "Garden" }),
          ),
          users.remove(viewer.userId, sessions.endForUser(viewer.userId)).pipe(Effect.orDie),
        ),
      ).pipe(Effect.provide(database));

      assert.equal(error._tag, "Denied");
    }),
  ),
);

test(
  "an edit waiting behind a revocation must recheck its grant before submission",
  liveEffect(() =>
    Effect.gen(function* () {
      const { grant, rpc, signIn, database } = yield* installation;
      const cookie = yield* signIn("owner");
      const { id, client } = yield* grant(cookie, "edit");
      const start = yield* Deferred.make<void>();

      const pending = yield* Deferred.await(start).pipe(
        Effect.andThen(
          client("Create", { commandId: randomUUID(), projectId: randomUUID(), name: "Garden" }),
        ),
        Effect.flip,
        Effect.forkScoped,
      );

      const [, response] = yield* SqlClient.SqlClient.use((sql) =>
        overlapWrites(
          sql`select id from project_grants where id=${id} for update`,
          rpc(cookie, { _tag: "Revoke", id, revision: 1 }),
          Deferred.succeed(start, undefined).pipe(
            Effect.andThen(Fiber.await(pending)),
            Effect.timeoutOption("300 millis"),
          ),
        ),
      ).pipe(Effect.provide(database));

      assert.equal(response.outcome, "Success");
      assert.equal((yield* Fiber.join(pending))._tag, "Denied");
      assert.match((yield* rpc(cookie, { _tag: "ReadProjects" })).value, { projects: [] });
    }),
  ),
);

test(
  "revoking a grant stops a live reader and denies a saved reply before replay",
  liveEffect(() =>
    Effect.gen(function* () {
      const { grant, rpc, signIn } = yield* installation;
      const cookie = yield* signIn("owner");
      const { id, client } = yield* grant(cookie, "edit");
      const other = yield* grant(yield* signIn("other"), "edit");
      const reader = yield* grant(cookie, "read");

      const edit = {
        _tag: "Create",
        commandId: randomUUID(),
        projectId: randomUUID(),
        name: "Orchard",
      } as const;

      assert.equal((yield* Effect.flip(execute(reader.client, edit)))._tag, "Denied");
      const receipt = yield* execute(client, edit);
      assert.deepEqual(yield* execute(client, edit), receipt);

      const stale = {
        projectId: edit.projectId,
        commandId: randomUUID(),
        revision: 2,
        name: "New name",
      };

      const conflict = yield* Effect.flip(client("Rename", stale));
      assert.deepEqual(conflict, { _tag: "RevisionConflict", expected: 2, actual: 1 });
      const refused = yield* Effect.flip(reader.client("Rename", stale));
      assert.equal(refused._tag, "Denied");
      assert(!("actual" in refused));
      assert.deepEqual(yield* Effect.flip(other.client("Rename", stale)), {
        _tag: "ProjectMissing",
        projectId: edit.projectId,
      });
      assert.deepEqual((yield* other.client("ReadProjects", {})).projects, []);
      assert.equal((yield* reader.client("ReadProjects", {})).projects[0]?.name, "Orchard");
      let deliveries = 0;

      const failure = yield* client("WatchProjects", {}).pipe(
        Stream.take(2),
        Stream.runForEach(() =>
          Effect.gen(function* () {
            deliveries++;
            assert.equal(
              (yield* rpc(cookie, { _tag: "Revoke", revision: 1, id })).outcome,
              "Success",
            );
          }),
        ),
        Effect.flip,
      );

      assert.equal(failure._tag, "Denied");
      assert.equal(deliveries, 1);
      assert.equal((yield* Effect.flip(execute(client, edit)))._tag, "Denied");
      assert.equal((yield* reader.client("ReadProjects", {})).projects.length, 1);
    }),
  ),
);

test(
  "a private installation refuses anonymous administration",
  liveEffect(() =>
    Effect.gen(function* () {
      const { database, rpc, signIn, grant } = yield* installation;
      const cookie = yield* signIn("owner");
      yield* grant(cookie, "edit");
      assert.equal((yield* rpc("", { _tag: "ReadProjects" })).outcome, "Denied");

      const override = yield* Layer.build(
        AuthSettingsStore.layer.pipe(
          Layer.provide(database),
          Layer.provide(testHubConfig({ authModeOverride: "none" })),
        ),
      ).pipe(Effect.exit);

      assert(override._tag === "Failure");
      assert(Cause.pretty(override.cause).includes("FLEETFROG_AUTH_MODE"));

      const switched = yield* Layer.build(
        AuthSettingsStore.layer.pipe(
          Layer.provide(database),
          Layer.provide(testHubConfig({ projects: "cluster" })),
        ),
      ).pipe(Effect.exit);

      assert(switched._tag === "Failure");
      assert(Cause.pretty(switched.cause).includes("kept projects in memory"));
    }),
  ),
);

test(
  "a project write links authorisation, decision and view without exporting its input",
  liveEffect(() =>
    Effect.gen(function* () {
      const { tracing, bodies } = yield* traceReceiver;

      const traceId = yield* Effect.gen(function* () {
        const { grant, signIn, rpc } = yield* installation;
        const cookie = yield* signIn("private-owner");
        const { client } = yield* grant(cookie, "edit");

        const edit = {
          _tag: "Create",
          projectId: randomUUID(),
          commandId: randomUUID(),
          name: "private-prompt",
        } as const;

        yield* execute(client, edit);
        assert.equal(
          (yield* rpc(cookie, { _tag: "Create", name: "private-malformed" })).outcome,
          "Defect",
        );
        assert.equal(
          (yield* Effect.flip(execute(client, { ...edit, name: "private-result" })))._tag,
          "CommandIdReused",
        );

        return (yield* Effect.currentSpan).traceId;
      }).pipe(Effect.withSpan("Test.client"), Effect.scoped, Effect.provide(tracing));

      const body = bodies.join("");
      assert.notContains(body, traceId);
      const spans = readSpans(bodies);
      const send = spans.find((span) => span.name === "Domain.send Project.CreateProject");
      assert(send);

      const decision = spans.find(
        (span) =>
          span.name === "Domain.decide Project.CreateProject" && span.parentSpanId === send.spanId,
      );

      assert(decision);
      assert.equal(decision.traceId, send.traceId);

      const view = spans.find(
        (span) => span.traceId === send.traceId && span.name === "Projects.view",
      );

      assert(view);

      const transaction = spans.find(
        (span) => span.parentSpanId === view.spanId && span.name === "sql.transaction",
      );

      assert(transaction);
      assert(
        spans.some(
          (span) => span.parentSpanId === transaction.spanId && span.name === "SQL UPDATE projects",
        ),
      );
      assert(
        spans.some(
          (span) => span.traceId === decision.traceId && span.name === "Projects.authorize",
        ),
      );

      for (const step of [
        "Projects.authorize",
        "Projects.commit",
        "Domain.send Project.CreateProject",
        "Projects.view",
      ]) {
        assert.contains(body, step);
      }

      assert(!/private-|exception|stacktrace|Bearer|token_hash/.test(body));
    }),
  ),
);

test(
  "the Projects fleet reports the initial snapshot and new checkouts during continuous activity",
  liveEffect(() =>
    Effect.gen(function* () {
      const { feed, scan } = yield* installationWithMachine;
      yield* feed.invalidate.pipe(Effect.repeat(Schedule.spaced("25 millis")), Effect.forkScoped);

      const counts = yield* feed.watch("admin").pipe(
        Stream.map((fleet) => fleet.repositories.length),
        Stream.changes,
        Stream.take(2),
        Stream.tap((count) => (count === 0 ? scan("orchard") : Effect.void)),
        Stream.runCollect,
        Effect.timeout("2 seconds"),
      );

      assert.deepEqual(counts, [0, 1]);
    }),
  ),
);

test(
  "an offline copy keeps its observation time and a new origin needs an explicit correction",
  liveEffect(() =>
    Effect.gen(function* () {
      const { signIn, grant, machineId, now, scan } = yield* installationWithMachine;
      const { client } = yield* grant(yield* signIn("owner"), "edit");
      yield* scan("member portal\u2028api");
      assert.deepEqual((yield* client("ReadProjects", {})).projects, []);
      const projectId = randomUUID();
      const linkId = randomUUID();
      yield* execute(client, {
        _tag: "Create",
        name: "Orchard",
        projectId,
        commandId: randomUUID(),
      });

      const link = {
        projectId,
        linkId,
        key: "remote:example.test/member portal\u2028api",
        purpose: "API",
      };

      yield* execute(client, { ...link, _tag: "Link", commandId: randomUUID() });

      const read = client("ReadProjects", {}).pipe(
        Effect.map((snapshot) => snapshot.projects[0]?.links[0]),
      );

      const saved = yield* read;
      assert(saved);
      assert.match(saved.copies, [
        {
          machineId,
          path: "/private-path/backend",
          online: false,
          observedAt: DateTime.formatIso(now),
        },
      ]);
      yield* scan("member portal\u2028api", "Archive");
      assert.match((yield* read)?.copies, [{ archived: true, path: "/private-path/backend" }]);
      yield* scan("renamed");
      assert.deepEqual(yield* read, { ...saved, copies: [] });
      yield* execute(client, {
        ...link,
        _tag: "Correct",
        revision: saved.revision,
        key: "remote:example.test/renamed",
        commandId: randomUUID(),
      });
      assert.match(yield* read, { linkId, purpose: "API", copies: saved.copies });
    }),
  ),
);

test(
  "project reads keep ambiguous references and environments distinct without accepting credentials",
  liveEffect(() =>
    Effect.gen(function* () {
      const { grant, signIn, rpc } = yield* installation;
      const cookie = yield* signIn("owner");
      const { client } = yield* grant(cookie, "edit");
      const projectId = randomUUID();
      yield* execute(client, {
        _tag: "Create",
        name: "Orchard",
        projectId,
        commandId: randomUUID(),
      });
      const sentry = { _tag: "SentryProject", organization: "orchard", projectId: "415" } as const;

      const add = {
        _tag: "AddReference",
        projectId,
        label: "API errors",
        purpose: "Investigate errors",
        resource: "API",
        environment: "staging",
        target: sentry,
      } as const;

      for (const target of [
        { ...sentry, token: "unexpected field" },
        { _tag: "JiraBoard", site: "user:password@example.test", boardId: "32" },
        { _tag: "Folder", machineId: randomUUID(), path: "/work/../other" },
        { _tag: "AwsAccount", accountId: "123" },
      ]) {
        const response = yield* rpc(cookie, {
          ...add,
          commandId: randomUUID(),
          linkId: randomUUID(),
          target,
        });

        assert.equal(response.outcome, "Defect");
      }

      const entries = [
        add,
        { ...add, environment: "production" },
        { ...add, target: { ...sentry, projectId: "416" } },
      ];

      for (const entry of entries) {
        yield* execute(client, { ...entry, linkId: randomUUID(), commandId: randomUUID() });
      }

      const [project] = (yield* client("ReadProjects", {})).projects;
      assert(project);
      assert.deepEqual(
        project.references.map(({ environment, target }) => [environment, target]),
        [
          ["staging", sentry],
          ["production", sentry],
          ["staging", { ...sentry, projectId: "416" }],
        ],
      );
      assert.deepEqual(project.links, []);
    }),
  ),
);

test(
  "only the signed-in owner can change the appearance or delete a project",
  liveEffect(() =>
    Effect.gen(function* () {
      const { grant, rpc, signIn } = yield* installation;
      const cookie = yield* signIn("owner");
      const { client } = yield* grant(cookie, "edit");
      const projectId = randomUUID();

      const { revision } = yield* execute(client, {
        _tag: "Create",
        projectId,
        commandId: randomUUID(),
        name: "Orchard",
      });

      const rename = {
        _tag: "Rename",
        projectId,
        commandId: randomUUID(),
        name: "Garden",
        revision,
        appearance: { groupId: null, icon: "leaf", revision: 0 },
      } as const;

      assert.equal((yield* Effect.flip(execute(client, rename)))._tag, "Denied");

      const remove = { _tag: "Delete", projectId, commandId: randomUUID(), revision } as const;
      assert.equal((yield* Effect.flip(execute(client, remove)))._tag, "Denied");
      assert.equal((yield* rpc(yield* signIn("other"), remove)).outcome, "ProjectMissing");
      assert.equal((yield* rpc(cookie, remove)).outcome, "Success");
      assert.deepEqual((yield* client("ReadProjects", {})).projects, []);
    }),
  ),
);

const projectRace = Effect.gen(function* () {
  const { rpc, signIn, sessions, database } = yield* installation;
  const first = yield* signIn("owner");
  const sql = yield* SqlClient.SqlClient.pipe(Effect.provide(database));

  const [session] = yield* sql`select user_id,token_hash from dashboard_sessions`.pipe(
    Effect.flatMap(
      Schema.decodeUnknownEffect(
        Schema.NonEmptyArray(Schema.Struct({ user_id: UserId, token_hash: Schema.String })),
      ),
    ),
  );

  const second = `${sessions.cookie}=${yield* sessions.start(session.user_id)}`;
  const projectId = randomUUID();
  const create = { _tag: "Create", projectId, name: "Orchard", commandId: randomUUID() };
  assert.equal((yield* rpc(first, create)).outcome, "Success");
  const remove = { _tag: "Delete", projectId, commandId: randomUUID(), revision: 1 };

  const duringDelete = Effect.fnUntraced(function* (request: unknown) {
    const [, response] = yield* overlapWrites(
      sql`select 1 from dashboard_sessions where token_hash=${session.token_hash} for update`,
      rpc(first, request),
      rpc(second, remove).pipe(
        Effect.orDie,
        Effect.tap((result) => Effect.sync(() => assert.equal(result.outcome, "Success"))),
      ),
    ).pipe(Effect.provide(database));

    return response.outcome;
  });

  return { sql, owner: session.user_id, projectId, duringDelete, signIn, rpc, first, create };
});

test(
  "a waiting appearance save cannot change the directory after deletion",
  liveEffect(() =>
    Effect.gen(function* () {
      const { sql, owner, projectId, duringDelete } = yield* projectRace;

      const outcome = yield* duringDelete({
        _tag: "SetAppearance",
        revision: 0,
        icon: "apple",
        projectId,
        groupId: null,
      });

      assert.equal(outcome, "Conflict");
      assert.deepEqual(
        yield* sql`select 1 from project_appearance where owner=${owner} and project_id=${projectId}`,
        [],
      );
      assert.deepEqual(yield* sql`select directory_revision from users where id=${owner}`, [
        { directory_revision: 0 },
      ]);
    }),
  ),
);

test(
  "a reader cannot select a missing project, a different owner's project or a project deleted while issuance waits",
  liveEffect(() =>
    Effect.gen(function* () {
      const { rpc, signIn, first, create, projectId, duringDelete } = yield* projectRace;

      const issue = {
        _tag: "IssueGrant",
        id: randomUUID(),
        label: "Work",
        access: "read",
        projects: [projectId],
      };

      const other = yield* signIn("other");
      assert.equal(
        (yield* rpc(first, { ...issue, projects: [projectId, randomUUID()] })).outcome,
        "InvalidSelection",
      );
      assert.equal(
        (yield* rpc(first, { ...issue, fleetActions: true })).outcome,
        "InvalidSelection",
      );
      assert.equal((yield* rpc(other, issue)).outcome, "InvalidSelection");
      assert.equal((yield* rpc(other, create)).outcome, "Success");
      assert.equal(yield* duringDelete(issue), "InvalidSelection");
      assert.deepEqual((yield* rpc(first, { _tag: "ListGrants" })).value, []);
      assert.equal((yield* rpc(other, issue)).outcome, "Success");
    }),
  ),
);

test(
  "a waiting history move cannot assign a session to a deleted project",
  liveEffect(() =>
    Effect.gen(function* () {
      const { sql, owner, projectId, duringDelete } = yield* projectRace;
      const session = randomUUID();
      const from = randomUUID();
      yield* sql`insert into history_sessions(owner,session,project,machine,events,target)
      values (${owner},${session},${from},'workshop',1,1)`;
      assert.equal(
        yield* duringDelete({ _tag: "Move", session, from, project: projectId }),
        "Denied",
      );
      assert.deepEqual(
        yield* sql`select assigned_project from history_sessions where owner=${owner} and session=${session}`,
        [{ assigned_project: null }],
      );
    }),
  ),
);

test(
  "an outage blocks new selections but preserves grant edits",
  liveEffect(() =>
    Effect.gen(function* () {
      let offline = false;

      const outage = Effect.die(
        new ClusterError.RunnerUnavailable({
          address: new RunnerAddress.RunnerAddress({ host: "runner", port: 10000 }),
        }),
      );

      const store = domainStore.pipe(
        Layer.updateService(Project, (project) => ({
          ...project,
          get: (key) => (offline ? outage : project.get(key)),
          send: (command, options) =>
            offline || command._tag === "RenameProject" ? outage : project.send(command, options),
        })),
        Layer.updateService(OwnerProjects, (view) => ({
          ...view,
          get: (key, options) => (offline ? outage : view.get(key, options)),
          history: Effect.suspend(() => (offline ? outage : view.history)),
        })),
        Layer.provide(Projects.layer(Handlers)),
        Layer.provide(InMemory),
      );

      const { rpc, signIn } = yield* machineInstallation(store);
      const owner = yield* signIn("owner");
      const projectId = randomUUID();
      const create = { _tag: "Create", name: "Orchard", projectId, commandId: randomUUID() };
      assert.equal((yield* rpc(owner, create)).outcome, "Success");

      const issue = {
        _tag: "IssueGrant",
        id: randomUUID(),
        label: "Work",
        access: "read",
        projects: [projectId],
      };

      const retained = { ...issue, id: randomUUID() };
      assert.equal((yield* rpc(owner, retained)).outcome, "Success");
      offline = true;
      assert.equal(
        (yield* rpc(owner, {
          _tag: "Update",
          id: retained.id,
          label: "Renamed",
          projects: retained.projects,
          historyRead: false,
          revision: 1,
        })).outcome,
        "Success",
      );
      assert.equal((yield* rpc(owner, issue)).outcome, "ProjectsUnavailable");
      offline = false;
      assert.equal((yield* rpc(owner, issue)).outcome, "Success");
      assert.equal(
        (yield* rpc(owner, {
          _tag: "Rename",
          projectId,
          name: "Garden",
          commandId: randomUUID(),
          revision: 1,
        })).outcome,
        "ProjectsUnavailable",
      );
    }),
  ),
);

test(
  "a runner defect stays private and the uncertain edit blocks access until it settles",
  liveEffect(() =>
    Effect.gen(function* () {
      const store = domainStore.pipe(
        Layer.updateService(Project, (project) => ({
          ...project,
          send: (command, options) =>
            command._tag === "DeleteProject"
              ? Effect.die(new Error("private runner diagnostic"))
              : project.send(command, options),
        })),
        Layer.provide(Projects.layer(Handlers)),
        Layer.provide(InMemory),
      );

      const { rpc, signIn } = yield* installationWithStore(store);
      const cookie = yield* signIn("owner");
      const projectId = randomUUID();
      const create = { _tag: "Create", name: "Orchard", projectId, commandId: randomUUID() };
      assert.equal((yield* rpc(cookie, create)).outcome, "Success");

      const result = yield* rpc(cookie, {
        _tag: "Delete",
        projectId,
        commandId: randomUUID(),
        revision: 1,
      });

      assert.equal(result.outcome, "Defect");
      assert(!result.wire.includes("private runner diagnostic"));
      assert.match((yield* rpc(cookie, { _tag: "ReadProjects" })).value, {
        projects: [{ projectId }],
      });
      assert.equal(
        (yield* rpc(cookie, {
          _tag: "IssueGrant",
          access: "read",
          id: randomUUID(),
          label: "Work",
          projects: [projectId],
        })).outcome,
        "ProjectsUnavailable",
      );
    }),
  ),
);
