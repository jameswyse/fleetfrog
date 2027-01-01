import { randomUUID } from "node:crypto";

import * as InMemory from "@alchemy.run/domain/InMemory";
import { Deferred, Effect, Fiber, Layer, Stream } from "effect";
import { ClusterError, RunnerAddress } from "effect/cluster";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { Project } from "@fleetfrog/domain/Project/Project.aggregate";
import { ProjectErasure } from "@fleetfrog/domain/Project/ProjectErasure.policy";
import { Handlers, Projects } from "@fleetfrog/domain/Projects.model";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { recordedEntries, recordedEvents } from "../activity/testAuditLog.ts";
import { ChangeNotices } from "../dashboard/changeNotices.ts";
import { overlapWrites, TestDatabase } from "../persistence/testDatabase.ts";
import { testHubConfig } from "../testHubConfig.ts";
import { readDirectory } from "./projectDirectory.ts";
import { domainStore, ProjectStore } from "./projectStore.ts";
import { testLostCommit } from "./testLostCommit.ts";

import type { Owner } from "../client/clientAuthenticationLive.ts";

const runnerUnavailable = new ClusterError.RunnerUnavailable({
  address: new RunnerAddress.RunnerAddress({ host: "runner", port: 10000 }),
});

const owner = UserId.make(randomUUID());
const projectId = randomUUID();
const create = { _tag: "Create", name: "Orchard", projectId, commandId: randomUUID() } as const;

const backend = {
  _tag: "Link",
  projectId,
  commandId: randomUUID(),
  linkId: randomUUID(),
  key: "remote:example.test/orchard/backend",
  purpose: "Backend",
} as const;

const caller: Owner = {
  _tag: "Owner",
  role: "admin",
  owner,
  projects: Effect.succeed("all"),
  history: Effect.succeed("all"),
  write: Effect.void,
};

const database = Layer.effectDiscard(
  SqlClient.SqlClient.use(
    (sql) =>
      sql`insert into users(id,email,display_name,role,created_at) values(${owner},'test@example.test','Test','admin','2026-01-01T00:00:00.000Z')`,
  ),
).pipe(Layer.provideMerge(TestDatabase), Layer.merge(testHubConfig({ projects: "cluster" })));

const model = Projects.layer(Handlers).pipe(Layer.provide(InMemory.InMemory));
const live = domainStore.pipe(Layer.provide(model), Layer.provideMerge(database));

test(
  "independent links survive simultaneous edits and a lost reply",
  liveEffect(() =>
    Effect.gen(function* () {
      const store = yield* ProjectStore;
      assert.deepEqual(yield* store.list(owner), []);
      const receipt = yield* store.execute(caller, create);

      const second = {
        ...backend,
        linkId: randomUUID(),
        commandId: randomUUID(),
        key: "remote:example.test/orchard/dashboard",
      };

      yield* Effect.all([store.execute(caller, backend), store.execute(caller, second)], {
        concurrency: 2,
      });
      assert.deepEqual(yield* store.execute(caller, create), receipt);

      const duplicate = yield* store.execute(caller, {
        ...backend,
        commandId: randomUUID(),
        linkId: randomUUID(),
        purpose: "Another",
      });

      assert.equal(duplicate.status, "Unchanged");
      const [saved] = yield* store.list(owner);
      assert(saved);
      assert.equal(saved.revision, 3);
      assert.deepEqual(saved.links.map((link) => link.key).toSorted(), [backend.key, second.key]);
      assert.deepEqual(yield* store.list(UserId.make(randomUUID())), []);
      const link = saved.links.find((item) => item.key === backend.key);
      assert(link);

      const change = {
        ...backend,
        _tag: "Correct" as const,
        commandId: randomUUID(),
        revision: link.revision,
        key: "remote:example.test/orchard/api",
      };

      const titled = yield* store.execute(caller, { ...change, title: "Public API" });

      const corrected = yield* store.execute(caller, {
        ...change,
        commandId: randomUUID(),
        revision: titled.revision,
        purpose: "Serve requests",
      });

      const readLink = () =>
        store
          .list(owner)
          .pipe(
            Effect.map((projects) =>
              projects[0]?.links.find((item) => item.linkId === link.linkId),
            ),
          );

      assert.match(yield* readLink(), { title: "Public API", purpose: "Serve requests" });
      yield* store.execute(caller, {
        ...change,
        commandId: randomUUID(),
        revision: corrected.revision,
        title: "",
      });
      assert.equal((yield* readLink())?.title, "");

      const refused = yield* Effect.flip(
        store.execute(caller, { ...change, commandId: randomUUID(), purpose: "stale" }),
      );

      assert.equal(refused._tag, "RevisionConflict");
      const replay = yield* Effect.flip(store.execute(caller, { ...create, name: "Other" }));
      assert.equal(replay._tag, "CommandIdReused");
      const sql = yield* SqlClient.SqlClient;
      const changes = (yield* recordedEntries(sql)).map(({ detail }) => detail?.change ?? null);
      assert.deepEqual(changes, [
        null,
        "RepositoryLinked",
        "RepositoryLinked",
        "RepositoryChanged",
        "RepositoryChanged",
        "RepositoryChanged",
      ]);
    }).pipe(Effect.provide(live)),
  ),
);

test(
  "a delete stays pending when the project has left the list but erasure has not run",
  liveEffect(() => {
    const delayed = ProjectErasure.toLayer(Effect.succeed(() => Effect.void));

    return Effect.gen(function* () {
      const store = yield* ProjectStore;
      const { revision } = yield* store.execute(caller, create);

      const receipt = yield* store.execute(caller, {
        _tag: "Delete",
        projectId,
        revision,
        commandId: randomUUID(),
      });

      assert.deepEqual(yield* store.list(owner), []);
      assert.equal(receipt.status, "CatchingUp");
      yield* store.execute(caller, create);
      assert.deepEqual(yield* store.list(owner), []);
    }).pipe(
      Effect.provide(
        domainStore.pipe(
          Layer.provide(Projects.layer(delayed)),
          Layer.provide(InMemory.InMemory),
          Layer.provide(database),
        ),
      ),
    );
  }),
);

test(
  "deletion requires the current revision and retires the project ID across retries",
  liveEffect(() =>
    Effect.gen(function* () {
      const store = yield* ProjectStore;

      yield* store.execute(caller, create);
      const stale = { _tag: "Delete", projectId, revision: 1, commandId: randomUUID() } as const;
      const linked = yield* store.execute(caller, backend);
      assert.equal((yield* Effect.flip(store.execute(caller, stale)))._tag, "RevisionConflict");
      const remove = { ...stale, revision: linked.revision, commandId: randomUUID() };
      const receipt = yield* store.execute(caller, remove);
      assert.equal(receipt.status, "Saved");
      assert.deepEqual(yield* store.execute(caller, remove), { ...receipt, status: "Saved" });
      const retry = { ...remove, commandId: randomUUID() };
      assert.equal((yield* store.execute(caller, retry)).status, "Saved");

      assert.equal((yield* Effect.flip(store.execute(caller, create)))._tag, "ProjectMissing");
      assert.equal(
        (yield* Effect.flip(store.execute(caller, { ...create, commandId: randomUUID() })))._tag,
        "ProjectMissing",
      );
      assert.deepEqual(yield* store.list(owner), []);
      const late = { ...backend, commandId: randomUUID(), linkId: randomUUID() };
      assert.equal((yield* Effect.flip(store.execute(caller, late)))._tag, "ProjectMissing");
      assert.deepEqual(yield* recordedEvents(yield* SqlClient.SqlClient), [
        "ProjectCreated",
        "ProjectChanged",
        "ProjectDeleted",
      ]);
    }).pipe(Effect.provide(live)),
  ),
);

test(
  "a stale appearance cannot overwrite a newer icon when the name changes",
  liveEffect(() =>
    Effect.gen(function* () {
      const store = yield* ProjectStore;
      const appearance = { revision: 0, groupId: null, icon: "leaf" };
      const created = yield* store.execute(caller, { ...create, appearance });
      assert.equal(created.directoryRevision, 1);

      const renamed = yield* store.execute(caller, {
        _tag: "Rename",
        commandId: randomUUID(),
        name: "Garden",
        projectId,
        revision: created.revision,
        appearance: { ...appearance, icon: "rocket" },
      });

      assert.equal(renamed.directoryRevision, null);
      assert.match(yield* store.list(owner), [{ name: "Garden" }]);
      assert.deepEqual((yield* readDirectory(owner))?.appearances, [
        { projectId, ...appearance, revision: 1 },
      ]);
    }).pipe(Effect.provide(live)),
  ),
);

test(
  "a lost reply recovers the project name and icon together without repeating the edit",
  liveEffect(() =>
    Effect.gen(function* () {
      const store = yield* ProjectStore;
      const committed = yield* store.execute(caller, create);

      const rename = {
        _tag: "Rename",
        name: "Garden",
        appearance: { revision: 0, groupId: null, icon: "leaf" },
        projectId,
        revision: committed.revision,
        commandId: randomUUID(),
      } as const;

      const names = yield* store.watch(owner).pipe(
        Stream.take(2),
        Stream.mapEffect(
          Effect.fnUntraced(function* (projects) {
            if (projects[0]?.name === "Orchard") {
              const error = yield* Effect.flip(store.execute(caller, rename));
              assert.equal(error._tag, "ProjectsUnavailable");
            }

            return projects[0]?.name;
          }),
        ),
        Stream.runCollect,
        Effect.timeout("4 seconds"),
      );

      assert.deepEqual(names, ["Orchard", "Garden"]);
      assert.match(yield* store.list(owner), [{ name: "Garden", revision: 2 }]);
      const directory = yield* readDirectory(owner);
      assert.deepEqual(directory?.appearances, [
        { projectId, revision: 1, groupId: null, icon: "leaf" },
      ]);
      const retry = yield* store.execute(caller, rename);
      assert.equal(retry.directoryRevision, directory?.revision);
      assert.deepEqual(yield* readDirectory(owner), directory);
      assert.deepEqual(yield* recordedEvents(yield* SqlClient.SqlClient), [
        "ProjectCreated",
        "ProjectRenamed",
      ]);
    }).pipe(
      Effect.provide(
        domainStore.pipe(
          Layer.updateService(Project, (project) => {
            let lost = false;

            return {
              ...project,
              send(command, options) {
                if (command._tag !== "RenameProject" || lost) {
                  return project.send(command, options);
                }

                lost = true;

                return project
                  .send(command, options)
                  .pipe(Effect.andThen(Effect.die(runnerUnavailable)));
              },
            };
          }),
          Layer.provide(model),
          Layer.provideMerge(database),
        ),
      ),
    ),
  ),
);

test(
  "a delete with a lost reply leaves open pages after erasure even without a client retry",
  liveEffect(() =>
    Effect.gen(function* () {
      const store = yield* ProjectStore;
      yield* store.execute(caller, create);
      const gate = yield* Deferred.make<void>();

      const watching = yield* store.watch(owner).pipe(
        Stream.take(2),
        Stream.mapEffect((projects) =>
          Deferred.succeed(gate, undefined).pipe(Effect.as(projects.length)),
        ),
        Stream.runCollect,
        Effect.forkScoped,
      );

      const told = yield* ChangeNotices.use((notices) =>
        notices.watch(owner).pipe(Stream.take(2), Stream.runCollect),
      ).pipe(Effect.forkScoped({ startImmediately: true }));

      yield* Deferred.await(gate);
      const remove = { _tag: "Delete", projectId, commandId: randomUUID(), revision: 1 } as const;
      assert.equal((yield* Effect.flip(store.execute(caller, remove)))._tag, "ProjectsUnavailable");
      assert.deepEqual(yield* Fiber.join(watching).pipe(Effect.timeout("4 seconds")), [1, 0]);
      assert.deepEqual(yield* Fiber.join(told).pipe(Effect.timeout("4 seconds")), [
        ["repositoryLayout"],
        ["saves", "sessions"],
      ]);
      assert.deepEqual(yield* store.list(owner), []);
      assert.equal((yield* store.execute(caller, remove)).status, "Saved");
      assert.deepEqual(yield* recordedEvents(yield* SqlClient.SqlClient), [
        "ProjectCreated",
        "ProjectDeleted",
      ]);
    }).pipe(
      Effect.provide(
        domainStore.pipe(
          Layer.updateService(Project, (project) => {
            let lost = false;

            return {
              ...project,
              send(command, options) {
                if (command._tag !== "DeleteProject" || lost) {
                  return project.send(command, options);
                }

                lost = true;

                return project
                  .send(command, options)
                  .pipe(Effect.andThen(Effect.die(runnerUnavailable)));
              },
            };
          }),
          Layer.provide(model),
          Layer.provideMerge(ChangeNotices.layer),
          Layer.provideMerge(database),
        ),
      ),
    ),
  ),
);

test(
  "a restarted hub recovers an admitted edit and still names the client that asked for it",
  liveEffect(() =>
    Effect.gen(function* () {
      const offline = domainStore.pipe(
        Layer.updateService(Project, (project) => ({
          ...project,
          send: () => Effect.die(runnerUnavailable),
        })),
      );

      const sql = yield* SqlClient.SqlClient;
      const id = randomUUID();
      yield* sql`insert into project_grants(id,owner,token_hash,access,label)
        values(${id},${owner},'hash','edit','Notebook')`;

      const client = {
        ...caller,
        _tag: "Grant",
        id,
        access: "edit",
        settings: Effect.die("Unexpected settings access"),
        containerControl: Effect.die("Unexpected container control"),
        containerCleanup: Effect.die("Unexpected container clean-up"),
        skillsEdit: Effect.die("Unexpected skills edit"),
        containers: Effect.die("Unexpected container access"),
        fleetActions: Effect.die("Unexpected fleet access"),
      } as const;

      const failure = yield* ProjectStore.use((store) => store.execute(client, create)).pipe(
        Effect.provide(offline),
        Effect.flip,
      );

      assert.equal(failure._tag, "ProjectsUnavailable");

      const recovered = yield* ProjectStore.use((store) =>
        store.watch(owner).pipe(
          Stream.filter((projects) => projects.length > 0),
          Stream.take(1),
          Stream.runCollect,
          Effect.timeout("4 seconds"),
        ),
      ).pipe(Effect.provide(domainStore));

      assert.match(recovered, [[{ name: "Orchard", revision: 1 }]]);
      assert.deepEqual(yield* recordedEntries(sql), [
        {
          event: { _tag: "ProjectCreated" },
          by: { userId: owner, name: "Test", viaClient: true },
          detail: { name: "Orchard", viaClient: "Notebook" },
        },
      ]);
    }).pipe(Effect.provide(Layer.merge(model, database))),
  ),
);

test(
  "a watch sees a rename even when the connection fails before the commit becomes visible",
  liveEffect(() =>
    Effect.gen(function* () {
      const store = yield* ProjectStore;
      yield* store.execute(caller, create);
      const next = yield* Stream.toPull(store.watch(owner));
      assert.match(yield* next, [[{ name: "Orchard" }]]);

      const [error, update] = yield* overlapWrites(
        Effect.flip(
          store.execute(caller, {
            _tag: "Rename",
            projectId,
            commandId: randomUUID(),
            revision: 1,
            name: "Garden",
          }),
        ),
        next,
      ).pipe(Effect.timeout("4 seconds"));

      assert.equal(error._tag, "SqlError");
      assert.match(update, [[{ name: "Garden" }]]);
      assert.deepEqual(yield* recordedEvents(yield* SqlClient.SqlClient), [
        "ProjectCreated",
        "ProjectRenamed",
      ]);
    }).pipe(
      Effect.provide(
        domainStore.pipe(
          Layer.updateService(SqlClient.SqlClient, (sql) =>
            testLostCommit(
              sql,
              sql`select 1 from projects where owner=${owner} and project_id=${projectId} and saved::json->>'name'='Garden'`,
            ),
          ),
          Layer.provide(model),
          Layer.provideMerge(database),
        ),
      ),
    ),
  ),
);
