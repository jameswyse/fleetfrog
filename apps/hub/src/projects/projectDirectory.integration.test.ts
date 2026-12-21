import { randomUUID } from "node:crypto";

import { Effect, Stream } from "effect";
import { assert, test } from "ubqtest";

import { makeClient } from "@fleetfrog/protocol/dashboard/clientApi";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { installation } from "../client/testInstallation.ts";

const directory = Effect.fnUntraced(function* (url: string, cookie: string) {
  const client = yield* makeClient({ url, headers: { cookie } });
  const first = yield* client("WatchProjects", {}).pipe(Stream.runHead);
  assert(first._tag === "Some");
  assert(first.value.directory);

  return first.value.directory;
}, Effect.scoped);

const create = { _tag: "CreateGroup", name: "Garden", icon: "flower", color: "green" } as const;

test(
  "an open project watch receives a new directory group without a project edit",
  liveEffect(() =>
    Effect.gen(function* () {
      const { signIn, url } = yield* installation;
      const cookie = yield* signIn("owner");
      const client = yield* makeClient({ url, headers: { cookie } });

      const snapshots = yield* client("WatchProjects", {}).pipe(
        Stream.take(2),
        Stream.tap((snapshot) =>
          snapshot.directory?.groups.length === 0
            ? client("CreateGroup", { name: create.name, color: create.color, icon: create.icon })
            : Effect.void,
        ),
        Stream.runCollect,
      );

      assert.match(snapshots, [
        { directory: { groups: [] } },
        { directory: { groups: [{ name: create.name }] } },
      ]);
    }),
  ),
);

test(
  "directory settings belong to one signed-in owner and stay out of client grants",
  liveEffect(() =>
    Effect.gen(function* () {
      const { grant, rpc, signIn, url } = yield* installation;
      const owner = yield* signIn("owner");
      const other = yield* signIn("other");
      const { client } = yield* grant(owner, "edit");
      assert.equal((yield* rpc(owner, create, randomUUID())).outcome, "Denied");
      assert.equal(
        (yield* Effect.flip(
          client("CreateGroup", { name: create.name, color: create.color, icon: create.icon }),
        ))._tag,
        "Denied",
      );
      assert.equal(
        (yield* rpc(owner, { ...create, icon: "data:image/svg+xml;base64,AAAA" })).outcome,
        "Defect",
      );
      assert.equal((yield* rpc(owner, create)).outcome, "Success");
      assert.deepEqual(yield* directory(url, other), { revision: 0, groups: [], appearances: [] });

      const {
        groups: [group],
      } = yield* directory(url, owner);

      assert(group);
      const projectId = randomUUID();

      const place = {
        _tag: "SetAppearance",
        revision: 0,
        icon: null,
        projectId,
        groupId: group.id,
      };

      assert.equal((yield* rpc(owner, place)).outcome, "Conflict");
      assert.equal(
        (yield* rpc(other, {
          _tag: "Create",
          name: "Other",
          projectId,
          commandId: randomUUID(),
        })).outcome,
        "Success",
      );
      assert.equal((yield* rpc(other, place)).outcome, "Conflict");
    }),
  ),
);

test(
  "removing a group preserves projects and icons and rejects stale moves",
  liveEffect(() =>
    Effect.gen(function* () {
      const { rpc, signIn, url } = yield* installation;
      const cookie = yield* signIn("owner");
      const send = (body: unknown) => rpc(cookie, body);

      const read = directory(url, cookie);

      const projectId = randomUUID();
      assert.equal(
        (yield* rpc(cookie, {
          _tag: "Create",
          name: "Orchard",
          projectId,
          commandId: randomUUID(),
        })).outcome,
        "Success",
      );
      assert.equal((yield* send(create)).outcome, "Success");
      assert.equal((yield* send(create)).outcome, "Conflict");
      const empty = yield* read;
      const [group] = empty.groups;
      assert(group);

      const place = {
        _tag: "SetAppearance",
        revision: 0,
        icon: "apple",
        projectId,
        groupId: group.id,
      };

      const races = yield* Effect.all([send(place), send({ ...place, groupId: null })], {
        concurrency: 2,
      });

      assert.deepEqual(races.map((r) => r.outcome).toSorted(), ["Conflict", "Success"]);
      const first = (yield* read).appearances[0];
      assert(first);

      if (first.groupId === null) {
        assert.equal((yield* send({ ...place, revision: first.revision })).outcome, "Success");
      }

      const before = yield* read;

      const remove = {
        _tag: "DeleteGroup",
        id: group.id,
        revision: group.revision,
        directoryRevision: empty.revision,
      };

      assert.equal(
        (yield* send({
          ...remove,
          directoryRevision: before.revision,
          revision: group.revision + 1,
        })).outcome,
        "Conflict",
      );
      assert.deepEqual(yield* read, before);
      assert.equal((yield* send(remove)).outcome, "Conflict");
      assert.deepEqual(yield* read, before);
      assert.equal(
        (yield* send({ ...remove, directoryRevision: before.revision })).outcome,
        "Success",
      );
      const after = yield* read;
      assert.deepEqual(after.groups, []);
      assert.match(after.appearances, [{ projectId, icon: "apple", groupId: null }]);
      assert.equal(
        (yield* send({ ...place, revision: before.appearances[0]?.revision, groupId: null }))
          .outcome,
        "Conflict",
      );
      assert.equal(
        (yield* rpc(cookie, {
          _tag: "Delete",
          projectId,
          commandId: randomUUID(),
          revision: 1,
        })).outcome,
        "Success",
      );
      assert.deepEqual((yield* read).appearances, []);
    }),
  ),
);
