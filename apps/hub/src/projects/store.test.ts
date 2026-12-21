import { randomUUID } from "node:crypto";

import * as InMemory from "@alchemy.run/domain/InMemory";
import { RunWait } from "@alchemy.run/domain/Platform";
import { Context, Effect, Fiber, Layer, Queue, Stream } from "effect";
import { ClusterError, RunnerAddress } from "effect/cluster";
import { TestClock } from "effect/testing";
import { assert, test } from "ubqtest";

import { OwnerProjects } from "@fleetfrog/domain/Project/OwnerProjects.view";
import { Project } from "@fleetfrog/domain/Project/Project.aggregate";
import { ProjectErasure } from "@fleetfrog/domain/Project/ProjectErasure.policy";
import { Handlers, Projects } from "@fleetfrog/domain/Projects.model";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect, testEffect } from "@fleetfrog/testing/effectTest";

import { domainStore, ProjectStore } from "./store.ts";

import type { ProjectCommand } from "@fleetfrog/protocol/projects";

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

test(
  "a subscriber sees consecutive saved revisions even when the runner has no live transport",
  liveEffect(() =>
    Effect.gen(function* () {
      const view = yield* OwnerProjects;

      const context = yield* Layer.build(domainStore).pipe(
        Effect.provideService(OwnerProjects, {
          ...view,
          history: Effect.succeed({ complete: true }),
          watch: () => Stream.never,
        }),
      );

      const store = Context.get(context, ProjectStore);

      const names = yield* store.watch(owner).pipe(
        Stream.take(3),
        Stream.mapEffect(
          Effect.fnUntraced(function* (projects) {
            if (!projects.length) {
              yield* store.execute(owner, create);
              yield* store.execute(owner, {
                _tag: "Rename",
                commandId: randomUUID(),
                projectId,
                revision: 1,
                name: "Garden",
              });
            }

            return projects.map((project) => project.name);
          }),
        ),
        Stream.runCollect,
        Effect.timeout("3 seconds"),
      );

      assert.deepEqual(names, [[], ["Orchard"], ["Garden"]]);
    }).pipe(Effect.provide(Projects.layer(Handlers).pipe(Layer.provide(InMemory.InMemory)))),
  ),
);

test(
  "a commit after a runner failure reaches open and new subscribers without resubmission",
  liveEffect(() =>
    Effect.gen(function* () {
      const records = yield* Project;
      const runner = Context.get(yield* Layer.build(domainStore), ProjectStore);

      const context = yield* Layer.build(domainStore).pipe(
        Effect.provideService(Project, { ...records, send: () => Effect.die(runnerUnavailable) }),
      );

      const store = Context.get(context, ProjectStore);
      const names = yield* Queue.unbounded<readonly string[]>();
      yield* store.watch(owner).pipe(
        Stream.map((projects) => projects.map((project) => project.name)),
        Stream.runForEach((projects) => Queue.offer(names, projects)),
        Effect.forkScoped,
      );
      assert.deepEqual(yield* Queue.take(names), []);
      assert.equal((yield* Effect.flip(store.execute(owner, create)))._tag, "ProjectsUnavailable");
      yield* runner.execute(owner, create);
      assert.equal((yield* store.list(owner))[0]?.name, "Orchard");

      const next = yield* Stream.fromQueue(names).pipe(
        Stream.filter((projects) => projects.length > 0),
        Stream.runHead,
        Effect.timeout("2 seconds"),
      );

      assert.match(next, { _tag: "Some", value: ["Orchard"] });
      const reopened = yield* store.watch(owner).pipe(Stream.runHead);
      assert.match(reopened, { _tag: "Some", value: [{ name: "Orchard" }] });
    }).pipe(Effect.provide(Projects.layer(Handlers).pipe(Layer.provide(InMemory.InMemory)))),
  ),
);

const rename = {
  _tag: "Rename",
  projectId,
  revision: 1,
  name: "Garden",
  commandId: randomUUID(),
} as const;

const retryScenario = Effect.gen(function* () {
  const records = yield* Project;
  const runner = Context.get(yield* Layer.build(domainStore), ProjectStore);
  let offline = false;

  const context = yield* Layer.build(domainStore).pipe(
    Effect.provideService(Project, {
      ...records,
      send: (...args) => (offline ? Effect.die(runnerUnavailable) : records.send(...args)),
      get: (key) => (offline ? Effect.die(runnerUnavailable) : records.get(key)),
    }),
  );

  const store = Context.get(context, ProjectStore);

  const commit = (edit: ProjectCommand) =>
    runner.execute(owner, edit).pipe(Effect.provideService(RunWait, () => Effect.die("offline")));

  const loseReply = Effect.fnUntraced(function* (edit: ProjectCommand) {
    offline = true;
    assert.equal((yield* Effect.flip(store.execute(owner, edit)))._tag, "ProjectsUnavailable");
    offline = false;
  });

  return {
    store,
    commit,
    loseReply,
    disconnect: () => {
      offline = true;
    },
  };
});

test(
  "a confirmed retry keeps existing and new subscriptions available during a later runner outage",
  testEffect(() => {
    const platform = InMemory.make({ manual: true });

    return Effect.gen(function* () {
      const { store, commit, loseReply, disconnect } = yield* retryScenario;
      yield* loseReply(create);
      yield* commit(create);
      yield* platform.control.drain;

      const names = yield* store.watch(owner).pipe(
        Stream.map((projects) => projects.map((project) => project.name)),
        Stream.interruptWhen(Effect.sleep("10 seconds")),
        Stream.runCollect,
        Effect.forkScoped,
      );

      yield* TestClock.adjust("1 second");
      assert.equal((yield* store.execute(owner, create)).status, "Saved");
      disconnect();
      yield* TestClock.adjust("10 seconds");
      assert.deepEqual(yield* Fiber.join(names), [["Orchard"]]);
      const reopened = yield* store.watch(owner).pipe(Stream.runHead);
      assert.match(reopened, { _tag: "Some", value: [{ name: "Orchard" }] });
    }).pipe(Effect.provide(Projects.layer(Handlers).pipe(Layer.provide(platform.layer))));
  }),
);

test(
  "confirming one command still lets subscribers see another late edit on the same project",
  testEffect(() => {
    const platform = InMemory.make({ manual: true });

    return Effect.gen(function* () {
      const { store, commit, loseReply } = yield* retryScenario;
      yield* loseReply(create);
      yield* commit(create);
      yield* platform.control.drain;
      yield* loseReply(rename);

      const names = yield* store.watch(owner).pipe(
        Stream.map((projects) => projects.map((project) => project.name)),
        Stream.interruptWhen(Effect.sleep("10 seconds")),
        Stream.runCollect,
        Effect.forkScoped,
      );

      yield* TestClock.adjust("1 second");
      assert.equal((yield* store.execute(owner, create)).status, "Saved");
      yield* commit(rename);
      yield* TestClock.adjust("10 seconds");
      assert.deepEqual(yield* Fiber.join(names), [["Orchard"], ["Garden"]]);
    }).pipe(Effect.provide(Projects.layer(Handlers).pipe(Layer.provide(platform.layer))));
  }),
);

test(
  "confirming the older command last leaves the projected list readable without the aggregate",
  testEffect(() => {
    const platform = InMemory.make({ manual: true });

    return Effect.gen(function* () {
      const { store, commit, loseReply, disconnect } = yield* retryScenario;
      yield* loseReply(create);
      yield* commit(create);
      yield* commit(rename);
      yield* platform.control.drain;
      assert.equal((yield* store.execute(owner, rename)).status, "Saved");
      assert.equal((yield* store.execute(owner, create)).status, "Saved");
      disconnect();
      const reopened = yield* store.watch(owner).pipe(Stream.runHead);
      assert.match(reopened, { _tag: "Some", value: [{ name: "Garden" }] });
    }).pipe(Effect.provide(Projects.layer(Handlers).pipe(Layer.provide(platform.layer))));
  }),
);

test(
  "an older receipt cannot hide a later edit after its scheduled checks end",
  testEffect(() => {
    const platform = InMemory.make({ manual: true });

    return Effect.gen(function* () {
      const { store, commit, loseReply } = yield* retryScenario;
      yield* loseReply(create);
      yield* commit(create);
      yield* platform.control.drain;
      yield* loseReply(rename);
      yield* commit(rename);
      yield* TestClock.adjust("3 minutes");
      assert.equal((yield* store.execute(owner, create)).status, "Saved");
      assert.equal((yield* store.list(owner))[0]?.name, "Orchard");
      const reopened = yield* store.watch(owner).pipe(Stream.runHead);
      assert.match(reopened, { _tag: "Some", value: [{ name: "Garden" }] });
    }).pipe(Effect.provide(Projects.layer(Handlers).pipe(Layer.provide(platform.layer))));
  }),
);

test(
  "retrying an unchanged edit clears the outage without waiting for a new revision",
  testEffect(() => {
    const platform = InMemory.make({ manual: true });

    return Effect.gen(function* () {
      const { store, commit, loseReply, disconnect } = yield* retryScenario;
      yield* commit(create);
      yield* platform.control.drain;
      const duplicate = { ...create, commandId: randomUUID() };
      yield* loseReply(duplicate);
      assert.equal((yield* store.execute(owner, duplicate)).status, "Unchanged");
      disconnect();
      const reopened = yield* store.watch(owner).pipe(Stream.runHead);
      assert.match(reopened, { _tag: "Some", value: [{ name: "Orchard" }] });
    }).pipe(Effect.provide(Projects.layer(Handlers).pipe(Layer.provide(platform.layer))));
  }),
);

test(
  "a failed recheck tells subscribers to reconnect until the late commit can be read",
  liveEffect(() =>
    Effect.gen(function* () {
      const records = yield* Project;
      const runner = Context.get(yield* Layer.build(domainStore), ProjectStore);
      let offline = false;

      const context = yield* Layer.build(domainStore).pipe(
        Effect.provideService(Project, {
          ...records,
          send: () => Effect.die(runnerUnavailable),
          get: (key) => (offline ? Effect.die(new Error("Runner read failed")) : records.get(key)),
        }),
      );

      const store = Context.get(context, ProjectStore);

      const failure = yield* store.watch(owner).pipe(
        Stream.runForEach(() =>
          Effect.gen(function* () {
            const refused = yield* store.execute(owner, create).pipe(Effect.flip, Effect.orDie);
            assert.equal(refused._tag, "ProjectsUnavailable");
            offline = true;
          }),
        ),
        Effect.flip,
        Effect.timeout("2 seconds"),
      );

      assert.equal(failure._tag, "ProjectsUnavailable");
      const retry = store.watch(owner).pipe(Stream.runHead);
      assert.equal((yield* Effect.flip(retry))._tag, "ProjectsUnavailable");
      yield* runner.execute(owner, create);
      offline = false;
      assert.match(yield* retry, { _tag: "Some", value: [{ name: "Orchard" }] });
    }).pipe(Effect.provide(Projects.layer(Handlers).pipe(Layer.provide(InMemory.InMemory)))),
  ),
);

test(
  "a runner outage fails the initial subscription with a retryable error",
  liveEffect(() =>
    Effect.gen(function* () {
      const view = yield* OwnerProjects;

      const context = yield* Layer.build(domainStore).pipe(
        Effect.provideService(OwnerProjects, { ...view, history: Effect.die(runnerUnavailable) }),
      );

      const store = Context.get(context, ProjectStore);
      const error = yield* store.watch(owner).pipe(Stream.runHead, Effect.flip);
      assert.equal(error._tag, "ProjectsUnavailable");
    }).pipe(Effect.provide(Projects.layer(Handlers).pipe(Layer.provide(InMemory.InMemory)))),
  ),
);

test(
  "a fresh subscription reports an unavailable view without exposing its runner error",
  liveEffect(() =>
    Effect.gen(function* () {
      const view = yield* OwnerProjects;

      const context = yield* Layer.build(domainStore).pipe(
        Effect.provideService(OwnerProjects, {
          ...view,
          get: () => Effect.die(new Error("Runner view failed")),
        }),
      );

      const store = Context.get(context, ProjectStore);
      const error = yield* store.watch(owner).pipe(Stream.runHead, Effect.flip);
      assert.equal(error._tag, "ProjectsUnavailable");
    }).pipe(Effect.provide(Projects.layer(Handlers).pipe(Layer.provide(InMemory.InMemory)))),
  ),
);

test(
  "independent links survive simultaneous edits and a lost reply",
  liveEffect(() =>
    Effect.gen(function* () {
      const store = yield* ProjectStore;
      assert.deepEqual(yield* store.list(owner), []);
      const receipt = yield* store.execute(owner, create);

      const second = {
        ...backend,
        linkId: randomUUID(),
        commandId: randomUUID(),
        key: "remote:example.test/orchard/dashboard",
      };

      yield* Effect.all([store.execute(owner, backend), store.execute(owner, second)], {
        concurrency: 2,
      });
      assert.deepEqual(yield* store.execute(owner, create), receipt);

      const duplicate = yield* store
        .execute(owner, {
          ...backend,
          commandId: randomUUID(),
          linkId: randomUUID(),
          purpose: "Another",
        })
        .pipe(Effect.provideService(RunWait, () => Effect.die("view unavailable")));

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

      const titled = yield* store.execute(owner, { ...change, title: "Public API" });

      const corrected = yield* store.execute(owner, {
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
      yield* store.execute(owner, {
        ...change,
        commandId: randomUUID(),
        revision: corrected.revision,
        title: "",
      });
      assert.equal((yield* readLink())?.title, "");

      const refused = yield* Effect.flip(
        store.execute(owner, { ...change, commandId: randomUUID(), purpose: "stale" }),
      );

      assert.equal(refused._tag, "RevisionConflict");
      const replay = yield* Effect.flip(store.execute(owner, { ...create, name: "Other" }));
      assert.equal(replay._tag, "CommandIdReused");
    }).pipe(
      Effect.provide(
        domainStore.pipe(Layer.provide(Projects.layer(Handlers)), Layer.provide(InMemory.InMemory)),
      ),
    ),
  ),
);

test(
  "a committed edit returns a receipt even while its view is behind",
  liveEffect(() => {
    const platform = InMemory.make({ manual: true });

    return Effect.gen(function* () {
      const store = yield* ProjectStore;
      const receipt = yield* store.execute(owner, create);
      assert.equal(receipt.status, "CatchingUp");
      assert.equal(receipt.revision, 1);
      const pending = yield* Effect.flip(store.execute(owner, backend));
      assert.match(pending, { _tag: "ProjectNotVisible", projectId });
      yield* platform.control.drain;

      const first = yield* store
        .execute(owner, backend)
        .pipe(Effect.provideService(RunWait, () => Effect.die("offline")));

      assert.equal(first.status, "CatchingUp");
      assert.equal((yield* store.execute(owner, create)).revision, 1);
      const reopened = yield* store.watch(owner).pipe(Stream.take(1), Stream.runCollect);
      assert.equal(reopened[0]?.[0]?.links[0]?.key, backend.key);
      assert.equal((yield* Effect.flip(store.forHistory(owner)))._tag, "ProjectsUnavailable");
      assert(yield* store.exists(owner, projectId));
      assert.equal(yield* store.exists(UserId.make(randomUUID()), projectId), false);
      yield* platform.control.drain;
      assert.deepEqual(yield* store.execute(owner, backend), { ...first, status: "Saved" });
      assert.equal((yield* store.forHistory(owner))[0]?.links[0]?.key, backend.key);
      assert.equal((yield* store.list(owner))[0]?.name, "Orchard");
    }).pipe(
      Effect.provide(
        domainStore.pipe(Layer.provide(Projects.layer(Handlers)), Layer.provide(platform.layer)),
      ),
    );
  }),
);

test(
  "a failed view read after commit keeps the receipt for replay",
  liveEffect(() =>
    Effect.gen(function* () {
      const store = yield* ProjectStore;

      const receipt = yield* store
        .execute(owner, create)
        .pipe(Effect.provideService(RunWait, () => Effect.die("offline")));

      assert.equal(receipt.status, "CatchingUp");
      const replay = yield* store.execute(owner, create);
      assert.deepEqual(replay, { ...receipt, status: "Saved" });
    }).pipe(
      Effect.provide(
        domainStore.pipe(Layer.provide(Projects.layer(Handlers)), Layer.provide(InMemory.InMemory)),
      ),
    ),
  ),
);

test(
  "removing the last repository or replacing a folder keeps earlier receipts available without the view",
  liveEffect(() =>
    Effect.gen(function* () {
      const view = yield* OwnerProjects;
      const store = yield* ProjectStore;
      yield* store.execute(owner, create);
      const linked = yield* store.execute(owner, backend);
      const duplicate = { ...backend, commandId: randomUUID(), linkId: randomUUID() };
      const unchanged = yield* store.execute(owner, duplicate);
      yield* store.execute(owner, {
        _tag: "Unlink",
        projectId,
        commandId: randomUUID(),
        linkId: backend.linkId,
        revision: linked.revision,
      });

      const folder = {
        _tag: "AddReference",
        projectId: randomUUID(),
        commandId: randomUUID(),
        linkId: randomUUID(),
        label: "API",
        purpose: "Development",
        target: { _tag: "Folder", machineId: randomUUID(), path: "/orchard/api" },
      } as const;

      yield* store.execute(owner, {
        ...create,
        projectId: folder.projectId,
        commandId: randomUUID(),
      });
      const added = yield* store.execute(owner, folder);

      const change = {
        ...folder,
        _tag: "EditReference",
        revision: added.revision,
        commandId: randomUUID(),
        label: "Backend",
      } as const;

      const edited = yield* store.execute(owner, change);
      yield* store.execute(owner, {
        ...change,
        commandId: randomUUID(),
        revision: edited.revision,
        target: { _tag: "JiraBoard", site: "orchard.example.test", boardId: "11" },
      });

      const offline = yield* Layer.build(Layer.fresh(domainStore)).pipe(
        Effect.provideService(OwnerProjects, { ...view, get: () => Effect.die("offline") }),
      );

      const retry = Context.get(offline, ProjectStore);
      assert.deepEqual(yield* retry.execute(owner, duplicate), unchanged);
      assert.deepEqual(yield* retry.execute(owner, folder), { ...added, status: "CatchingUp" });
      assert.deepEqual(yield* retry.execute(owner, change), { ...edited, status: "CatchingUp" });
    }).pipe(
      Effect.scoped,
      Effect.provide(
        domainStore.pipe(
          Layer.provideMerge(Projects.layer(Handlers)),
          Layer.provide(InMemory.InMemory),
        ),
      ),
    ),
  ),
);

test(
  "a delete stays pending when the project has left the list but erasure has not run",
  liveEffect(() => {
    const delayed = ProjectErasure.toLayer(Effect.succeed(() => Effect.void));

    return Effect.gen(function* () {
      const store = yield* ProjectStore;
      const { revision } = yield* store.execute(owner, create);

      const receipt = yield* store.execute(owner, {
        _tag: "Delete",
        projectId,
        revision,
        commandId: randomUUID(),
      });

      assert.deepEqual(yield* store.list(owner), []);
      assert.equal(receipt.status, "CatchingUp");
    }).pipe(
      Effect.provide(
        domainStore.pipe(Layer.provide(Projects.layer(delayed)), Layer.provide(InMemory.InMemory)),
      ),
    );
  }),
);

test(
  "deletion requires the current revision and retires the project ID across retries",
  liveEffect(() => {
    const platform = InMemory.make({ manual: true });

    return Effect.gen(function* () {
      const store = yield* ProjectStore;

      const commit = (edit: ProjectCommand) =>
        store
          .execute(owner, edit)
          .pipe(Effect.provideService(RunWait, () => Effect.die("offline")));

      yield* commit(create);
      yield* platform.control.drain;
      const stale = { _tag: "Delete", projectId, revision: 1, commandId: randomUUID() } as const;
      const linked = yield* commit(backend);
      assert.equal((yield* Effect.flip(store.execute(owner, stale)))._tag, "RevisionConflict");
      const remove = { ...stale, revision: linked.revision, commandId: randomUUID() };
      const receipt = yield* commit(remove);
      assert.equal(receipt.status, "CatchingUp");
      yield* platform.control.drain;
      assert.deepEqual(yield* store.execute(owner, remove), { ...receipt, status: "Saved" });
      const retry = { ...remove, commandId: randomUUID() };
      assert.equal((yield* store.execute(owner, retry)).status, "Saved");
      assert.equal(yield* store.exists(owner, projectId), false);
      assert.equal((yield* Effect.flip(store.execute(owner, create)))._tag, "ProjectMissing");
      assert.equal(
        (yield* Effect.flip(store.execute(owner, { ...create, commandId: randomUUID() })))._tag,
        "ProjectMissing",
      );
      assert.deepEqual(yield* store.list(owner), []);
      const late = { ...backend, commandId: randomUUID(), linkId: randomUUID() };
      assert.equal((yield* Effect.flip(store.execute(owner, late)))._tag, "ProjectMissing");
    }).pipe(
      Effect.provide(
        domainStore.pipe(Layer.provide(Projects.layer(Handlers)), Layer.provide(platform.layer)),
      ),
    );
  }),
);
