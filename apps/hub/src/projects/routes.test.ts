import { randomUUID } from "node:crypto";

import { Cause, DateTime, Effect, Layer, Logger, Stream } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { AuthSettingsStore } from "../auth/authSettingsStore.ts";
import { overlapWrites } from "../persistence/testDatabase.ts";
import { testHubConfig } from "../testHubConfig.ts";
import { traceReceiver } from "../traceReceiver.testSupport.ts";
import { installation, installationWithMachine } from "./installation.testSupport.ts";

test(
  "a stale browser cannot read or save using another owner's cookie",
  liveEffect(() =>
    Effect.gen(function* () {
      const { post, signIn } = yield* installation;
      const cookie = yield* signIn("other");
      const expected = randomUUID();

      const edit = {
        _tag: "Create",
        projectId: randomUUID(),
        commandId: randomUUID(),
        name: "Orchard",
      };

      for (const body of [null, edit]) {
        assert.equal((yield* post("/rpc/projects", cookie, body, expected)).status, 403);
      }

      assert.equal(
        (yield* post(
          "/rpc/projects/grants",
          cookie,
          { _tag: "IssueAll", access: "edit" },
          expected,
        )).status,
        403,
      );

      for (const _tag of ["Sessions", "Usage", "Receipts", "PurgeCount"]) {
        assert.equal((yield* post("/rpc/history", cookie, { _tag })).status, 200);
        assert.equal((yield* post("/rpc/history", cookie, { _tag }, expected)).status, 403);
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
      const { post, signIn, database, grant } = yield* installation;
      const cookie = yield* signIn("owner");
      yield* grant(cookie, "edit");

      yield* SqlClient.SqlClient.use((sql) =>
        Effect.gen(function* () {
          yield* sql`alter table project_installation rename to offline_installation`;

          const write = yield* post("/rpc/projects/grants", cookie, {
            _tag: "IssueAll",
            access: "edit",
          });

          assert.equal(write.status, 503);
          assert(logs.join("").includes("SqlError"));
          assert.equal((yield* post("/auth/methods", cookie, { _tag: "TurnOff" })).status, 503);
          assert.equal((yield* post("/rpc/projects", cookie, null)).status, 200);

          yield* sql`update settings set auth_json = 'private-malformed-row'`;
          assert.equal((yield* post("/rpc/projects", cookie, null)).status, 503);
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
      const { post, signIn, database } = yield* installation;
      const cookie = yield* signIn("owner");

      const [, reply] = yield* SqlClient.SqlClient.use((sql) =>
        overlapWrites(
          sql`delete from dashboard_sessions`,
          post("/rpc/projects/grants", cookie, { _tag: "IssueAll", access: "edit" }),
        ),
      ).pipe(Effect.provide(database));

      assert.equal(reply.status, 403);
    }),
  ),
);

test(
  "turning off sign-in takes precedence over a grant waiting on the settings lock",
  liveEffect(() =>
    Effect.gen(function* () {
      const { post, signIn, database } = yield* installation;
      const cookie = yield* signIn("owner");

      const [, reply] = yield* SqlClient.SqlClient.use((sql) =>
        overlapWrites(
          sql`lock table settings, users in share row exclusive mode`,
          post("/rpc/projects/grants", cookie, { _tag: "IssueAll", access: "edit" }),
          sql`delete from dashboard_sessions`,
        ),
      ).pipe(Effect.provide(database));

      assert.equal(reply.status, 403);
    }),
  ),
);

test(
  "owners can recover grant IDs without tokens and ambiguous requests never issue access",
  liveEffect(() =>
    Effect.gen(function* () {
      const { post, signIn, grant } = yield* installation;
      const path = "/rpc/projects/grants";
      const cookie = yield* signIn("owner");
      const { id } = yield* grant(cookie, "read");
      yield* grant(yield* signIn("other"), "edit");
      assert.equal(
        (yield* post(path, cookie, { _tag: "IssueAll", access: "edit", revoke: id })).status,
        400,
      );
      assert.equal(
        (yield* post(path, cookie, { _tag: "Revoke", id: id.toUpperCase(), revision: 1 })).status,
        400,
      );
      const response = yield* post(path, cookie, { _tag: "List" });
      assert.deepEqual(yield* Effect.promise(() => response.json()), [
        { id, access: "read", historyRead: false, projects: "all", label: null, revision: 1 },
      ]);
    }),
  ),
);

test(
  "revoking a grant stops a live reader and denies a saved reply before replay",
  liveEffect(() =>
    Effect.gen(function* () {
      const { grant, post, signIn } = yield* installation;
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

      assert.equal((yield* Effect.flip(reader.client.execute(edit))).reason, "Denied");
      const receipt = yield* client.execute(edit);
      assert.deepEqual(yield* client.execute(edit), receipt);
      assert.deepEqual((yield* other.client.read).projects, []);
      assert.equal((yield* reader.client.read).projects[0]?.name, "Orchard");
      let deliveries = 0;

      const failure = yield* client.watch().pipe(
        Stream.take(2),
        Stream.runForEach(() =>
          Effect.gen(function* () {
            deliveries++;
            assert.equal(
              (yield* post("/rpc/projects/grants", cookie, { _tag: "Revoke", id, revision: 1 }))
                .status,
              200,
            );
          }),
        ),
        Effect.flip,
      );

      assert.equal(failure.reason, "Denied");
      assert.equal(deliveries, 1);
      assert.equal((yield* Effect.flip(client.execute(edit))).reason, "Denied");
      assert.equal((yield* reader.client.read).projects.length, 1);
    }),
  ),
);

test(
  "a private installation refuses anonymous administration",
  liveEffect(() =>
    Effect.gen(function* () {
      const { database, post, signIn, grant } = yield* installation;
      const cookie = yield* signIn("owner");
      yield* grant(cookie, "edit");
      assert.equal((yield* post("/auth/methods", cookie, { _tag: "TurnOff" })).status, 409);
      assert.equal((yield* post("/rpc/projects", "", null)).status, 403);

      const override = yield* Layer.build(
        AuthSettingsStore.layer.pipe(
          Layer.provide(database),
          Layer.provide(testHubConfig({ authModeOverride: "none" })),
        ),
      ).pipe(Effect.exit);

      assert(override._tag === "Failure");
      assert(Cause.pretty(override.cause).includes("Remove FLEETFROG_AUTH_MODE"));

      const switched = yield* Layer.build(
        AuthSettingsStore.layer.pipe(
          Layer.provide(database),
          Layer.provide(testHubConfig({ projects: "cluster" })),
        ),
      ).pipe(Effect.exit);

      assert(switched._tag === "Failure");
      assert(Cause.pretty(switched.cause).includes("different Projects store"));
    }),
  ),
);

test(
  "a project write links authorisation, decision and view without exporting its input",
  liveEffect(() =>
    Effect.gen(function* () {
      const { tracing, bodies } = yield* traceReceiver;

      const traceId = yield* Effect.gen(function* () {
        const { grant, signIn, post } = yield* installation;
        const cookie = yield* signIn("private-owner");
        const { client } = yield* grant(cookie, "edit");

        const edit = {
          _tag: "Create",
          projectId: randomUUID(),
          commandId: randomUUID(),
          name: "private-prompt",
        } as const;

        yield* client.execute(edit);
        assert.equal(
          (yield* post("/rpc/projects", cookie, { name: "private-malformed" })).status,
          400,
        );
        assert.equal(
          (yield* Effect.flip(client.execute({ ...edit, name: "private-result" }))).reason,
          "Conflict",
        );

        return (yield* Effect.currentSpan).traceId;
      }).pipe(Effect.withSpan("Test.client"), Effect.scoped, Effect.provide(tracing));

      const body = bodies.join("");
      assert.contains(body, traceId);

      for (const step of [
        "Projects.operation",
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
  "an offline copy keeps its observation time and a new origin needs an explicit correction",
  liveEffect(() =>
    Effect.gen(function* () {
      const { signIn, grant, machineId, now, scan } = yield* installationWithMachine;
      const { client } = yield* grant(yield* signIn("owner"), "edit");
      yield* scan("member portal\u2028api");
      assert.deepEqual((yield* client.read).projects, []);
      const projectId = randomUUID();
      const linkId = randomUUID();
      yield* client.execute({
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

      yield* client.execute({ ...link, _tag: "Link", commandId: randomUUID() });
      const read = client.read.pipe(Effect.map((snapshot) => snapshot.projects[0]?.links[0]));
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
      yield* client.execute({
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
      const { grant, signIn, post } = yield* installation;
      const cookie = yield* signIn("owner");
      const { client } = yield* grant(cookie, "edit");
      const projectId = randomUUID();
      yield* client.execute({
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
        const response = yield* post("/rpc/projects", cookie, {
          ...add,
          commandId: randomUUID(),
          linkId: randomUUID(),
          target,
        });

        assert.equal(response.status, 400);
      }

      const entries = [
        add,
        { ...add, environment: "production" },
        { ...add, target: { ...sentry, projectId: "416" } },
      ];

      for (const entry of entries) {
        yield* client.execute({ ...entry, linkId: randomUUID(), commandId: randomUUID() });
      }

      const [project] = (yield* client.read).projects;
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
  "only the signed-in owner can delete a project",
  liveEffect(() =>
    Effect.gen(function* () {
      const { grant, post, signIn } = yield* installation;
      const cookie = yield* signIn("owner");
      const { client } = yield* grant(cookie, "edit");
      const projectId = randomUUID();

      const { revision } = yield* client.execute({
        _tag: "Create",
        projectId,
        commandId: randomUUID(),
        name: "Orchard",
      });

      const remove = { _tag: "Delete", projectId, commandId: randomUUID(), revision } as const;
      assert.equal((yield* Effect.flip(client.execute(remove))).reason, "Denied");
      assert.equal((yield* post("/rpc/projects", yield* signIn("other"), remove)).status, 409);
      assert.equal((yield* post("/rpc/projects", cookie, remove)).status, 200);
      assert.deepEqual((yield* client.read).projects, []);
    }),
  ),
);
