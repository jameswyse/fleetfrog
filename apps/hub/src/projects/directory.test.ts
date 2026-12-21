import { randomUUID } from "node:crypto";

import { Effect, Schema } from "effect";
import { assert, test } from "ubqtest";

import { ProjectDirectory } from "@fleetfrog/protocol/dashboard/projectDirectory";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { installation } from "./installation.testSupport.ts";

const path = "/rpc/projects/directory";
const create = { _tag: "CreateGroup", name: "Garden", icon: "flower", color: "green" } as const;

test(
  "directory settings belong to one signed-in owner and stay out of client grants",
  liveEffect(() =>
    Effect.gen(function* () {
      const { grant, post, signIn } = yield* installation;
      const owner = yield* signIn("owner");
      const other = yield* signIn("other");
      const { client } = yield* grant(owner, "edit");
      assert.equal((yield* post(path, owner, create, randomUUID())).status, 403);
      assert.equal((yield* Effect.flip(client.arrange(create))).reason, "Denied");
      assert.equal(
        (yield* post(path, owner, { ...create, icon: "data:image/svg+xml;base64,AAAA" })).status,
        400,
      );
      assert.equal((yield* post(path, owner, create)).status, 200);
      assert.equal((yield* Effect.flip(client.directory(null))).reason, "Denied");
      const read = yield* post(path, other, { since: null });
      assert.deepEqual(yield* Effect.promise(() => read.json()), {
        revision: 0,
        groups: [],
        appearances: [],
      });
      const response = yield* post(path, owner, { since: null });

      const {
        groups: [group],
      } = yield* Schema.decodeUnknownEffect(ProjectDirectory)(
        yield* Effect.promise(() => response.json()),
      );

      assert(group);
      const projectId = randomUUID();

      const place = {
        _tag: "SetAppearance",
        revision: 0,
        icon: null,
        projectId,
        groupId: group.id,
      };

      assert.equal((yield* post(path, owner, place)).status, 409);
      assert.equal(
        (yield* post("/rpc/projects", other, {
          _tag: "Create",
          name: "Other",
          projectId,
          commandId: randomUUID(),
        })).status,
        200,
      );
      assert.equal((yield* post(path, other, place)).status, 409);
    }),
  ),
);

test(
  "removing a group preserves projects and icons and rejects stale moves",
  liveEffect(() =>
    Effect.gen(function* () {
      const { post, signIn } = yield* installation;
      const cookie = yield* signIn("owner");
      const send = (body: unknown) => post(path, cookie, body);

      const read = Effect.gen(function* () {
        const response = yield* send({ since: null });

        return yield* Schema.decodeUnknownEffect(ProjectDirectory)(
          yield* Effect.promise(() => response.json()),
        );
      });

      const projectId = randomUUID();
      assert.equal(
        (yield* post("/rpc/projects", cookie, {
          _tag: "Create",
          name: "Orchard",
          projectId,
          commandId: randomUUID(),
        })).status,
        200,
      );
      assert.equal((yield* send(create)).status, 200);
      assert.equal((yield* send(create)).status, 409);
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

      assert.deepEqual(
        races.map((r) => r.status).toSorted((a, b) => a - b),
        [200, 409],
      );
      const first = (yield* read).appearances[0];
      assert(first);

      if (first.groupId === null) {
        assert.equal((yield* send({ ...place, revision: first.revision })).status, 200);
      }

      const before = yield* read;
      const unchanged = yield* send({ since: before.revision });
      assert.equal(yield* Effect.promise(() => unchanged.json()), null);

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
        })).status,
        409,
      );
      assert.deepEqual(yield* read, before);
      assert.equal((yield* send(remove)).status, 409);
      assert.deepEqual(yield* read, before);
      assert.equal((yield* send({ ...remove, directoryRevision: before.revision })).status, 200);
      const after = yield* read;
      assert.deepEqual(after.groups, []);
      assert.match(after.appearances, [{ projectId, icon: "apple", groupId: null }]);
      assert.equal(
        (yield* send({ ...place, revision: before.appearances[0]?.revision, groupId: null }))
          .status,
        409,
      );
      assert.equal(
        (yield* post("/rpc/projects", cookie, {
          _tag: "Delete",
          projectId,
          commandId: randomUUID(),
          revision: 1,
        })).status,
        200,
      );
      assert.deepEqual((yield* read).appearances, []);
    }),
  ),
);
