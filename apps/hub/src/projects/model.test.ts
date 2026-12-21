import { randomUUID } from "node:crypto";

import * as InMemory from "@alchemy.run/domain/InMemory";
import { RunWait } from "@alchemy.run/domain/Platform";
import { probe, Story } from "@alchemy.run/domain/Story";
import { Context, Effect, Layer, Schema } from "effect";
import { assert, test } from "ubqtest";

import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect, testEffect } from "@fleetfrog/testing/effectTest";

import {
  EditProject,
  Handlers,
  OwnerProjects,
  ProjectChanged,
  ProjectRecord,
  Projects,
} from "./model.ts";
import { domainStore, ProjectStore } from "./store.ts";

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

const { then: expectEvents } = Story;
const story = Story.make(Projects, { layer: Handlers });

test(
  "repeating an import keeps the owner's new name and purpose",
  testEffect(() => {
    const project = {
      projectId,
      name: "Orchard Labs",
      revision: 3,
      links: [{ linkId: backend.linkId, key: backend.key, purpose: "Membership API", revision: 2 }],
      references: [],
      retired: [],
    };

    return story(
      Story.when(new EditProject({ owner, edit: create })),
      Story.when(new EditProject({ owner, edit: { ...backend, purpose: "Membership API" } })),
      Story.when(
        new EditProject({
          owner,
          edit: {
            _tag: "Rename",
            projectId,
            commandId: randomUUID(),
            name: "Orchard Labs",
            revision: 2,
          },
        }),
      ),
      Story.when(new EditProject({ owner, edit: create })),
      Story.when(new EditProject({ owner, edit: backend })),
      expectEvents(
        ProjectRecord.ref(`${owner}:${projectId}`),
        new ProjectChanged({
          owner,
          project: { ...project, name: "Orchard", revision: 1, links: [], awaitingFirstPath: true },
        }),
        new ProjectChanged({ owner, project: { ...project, name: "Orchard", revision: 2 } }),
        new ProjectChanged({ owner, project }),
      ),
      Story.view(OwnerProjects, owner, [project]),
      probe(({ instances }) => Effect.sync(() => assert.equal(instances.length, 1))),
    );
  }),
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

      assert.equal(refused.reason, "Conflict");
      const replay = yield* Effect.flip(store.execute(owner, { ...create, name: "Other" }));
      assert.equal(replay.reason, "Conflict");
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
      assert.equal(pending.reason, "Unavailable");
      yield* platform.control.drain;

      const first = yield* store
        .execute(owner, backend)
        .pipe(Effect.provideService(RunWait, () => Effect.die("offline")));

      assert.equal(first.status, "CatchingUp");
      assert.equal((yield* Effect.flip(store.forHistory(owner))).reason, "Unavailable");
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

test("the runner reads repository-only Orchard state, events and owner views", () => {
  const old = {
    projectId,
    name: "Orchard",
    revision: 2,
    retired: [],
    links: [{ key: backend.key, linkId: backend.linkId, purpose: "Backend", revision: 2 }],
  };

  const expected = { ...old, references: [] };
  const decode = Schema.decodeUnknownSync(Schema.toCodecJson(ProjectRecord.definition.state));
  assert.deepEqual(decode(old), expected);

  const event = Schema.decodeUnknownSync(Schema.toCodecJson(ProjectChanged))({
    _tag: "ProjectChanged",
    owner,
    project: old,
  });

  assert.deepEqual(event.project, expected);
  const state = OwnerProjects.definition.state;
  assert(state);
  const view = Schema.decodeUnknownSync(Schema.toCodecJson(state));
  assert.deepEqual(view([old]), [expected]);
});

test(
  "deletion requires the current revision and retires the project ID across retries",
  liveEffect(() =>
    Effect.gen(function* () {
      const store = yield* ProjectStore;
      yield* store.execute(owner, create);
      const stale = { _tag: "Delete", projectId, revision: 1, commandId: randomUUID() } as const;
      const linked = yield* store.execute(owner, backend);
      assert.equal((yield* Effect.flip(store.execute(owner, stale))).reason, "Conflict");
      const remove = { ...stale, revision: linked.revision, commandId: randomUUID() };
      const receipt = yield* store.execute(owner, remove);
      assert.deepEqual(yield* store.execute(owner, remove), receipt);
      assert.equal(yield* store.exists(owner, projectId), false);
      yield* store.execute(owner, { ...create, commandId: randomUUID() });
      assert.deepEqual(yield* store.list(owner), []);
      const late = { ...backend, commandId: randomUUID(), linkId: randomUUID() };
      assert.equal((yield* Effect.flip(store.execute(owner, late))).reason, "Conflict");
    }).pipe(
      Effect.provide(
        domainStore.pipe(Layer.provide(Projects.layer(Handlers)), Layer.provide(InMemory.InMemory)),
      ),
    ),
  ),
);
