import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { execute } from "../client/testInstallation.ts";
import { folder, decodeApproval, setup } from "./testHistory.ts";

const nestedReference = Effect.gen(function* () {
  const hub = yield* setup;
  const { history, machineId, key, editor } = hub;
  const projectId = randomUUID();
  const nested = folder + "/design";
  yield* execute(editor.client, {
    _tag: "Create",
    projectId,
    name: "Design",
    commandId: randomUUID(),
  });

  const add = {
    _tag: "AddReference",
    projectId,
    commandId: randomUUID(),
    linkId: randomUUID(),
    target: { _tag: "Folder", machineId, path: nested },
    label: "Designs",
    purpose: "Artwork",
  } as const;

  const before = yield* history.source(machineId, { version: 3, source: key.source });
  assert(before && "conflicts" in before);
  assert.deepEqual(before.conflicts, []);
  yield* execute(editor.client, add);

  return { ...hub, projectId, nested, add };
});

test(
  "a manual folder excludes nested work without authorising imports",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, key, rpc, owner, approve, projectId, nested } =
        yield* nestedReference;

      const after = yield* history.source(machineId, { version: 3, source: key.source });
      assert(after && "conflicts" in after);
      assert.deepEqual(after.conflicts, [nested]);
      assert.equal(
        (yield* rpc(owner, { ...approve, project: projectId, folder: nested })).outcome,
        "Denied",
      );
      assert.equal((yield* rpc(owner, approve)).outcome, "Conflict");
    }),
  ),
);

const reapprovedSource = Effect.gen(function* () {
  const hub = yield* nestedReference;
  const { key, owner, rpc, approve } = hub;

  yield* rpc(owner, { _tag: "Stop", source: key.source });
  const fresh = yield* rpc(owner, approve);
  assert.equal(fresh.outcome, "Success");

  const input = yield* decodeApproval(fresh.value);

  return { ...hub, input };
});

test(
  "removing a parent folder retains exclusions from the last approval",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, editor, owner, rpc, approve, projectId, nested, add, input } =
        yield* reapprovedSource;

      const approved = yield* history.source(machineId, { ...input, version: 3 });
      assert(approved && "conflicts" in approved);
      assert.deepEqual(approved.conflicts, [nested]);
      const alias = "/private-path";
      const aliasId = randomUUID();

      const linked = yield* execute(editor.client, {
        ...add,
        commandId: randomUUID(),
        linkId: aliasId,
        target: { ...add.target, path: alias },
      });

      const changed = yield* history.source(machineId, { ...input, version: 3 });
      assert(changed && "conflicts" in changed);
      assert.deepEqual(changed.conflicts, [alias, nested]);
      yield* rpc(owner, { _tag: "Stop", source: input.source });
      const reapproved = yield* rpc(owner, approve);
      const active = yield* decodeApproval(reapproved.value);
      yield* execute(editor.client, {
        _tag: "RemoveReference",
        projectId,
        commandId: randomUUID(),
        linkId: aliasId,
        revision: linked.revision,
      });
      const retained = yield* history.source(machineId, { ...active, version: 3 });
      assert(retained && "conflicts" in retained);
      assert.deepEqual(retained.conflicts, [alias, nested]);
      assert.equal((yield* rpc(owner, approve)).outcome, "Conflict");
    }),
  ),
);

test(
  "a reference at the checkout root blocks the entire source",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, editor, owner, rpc, approve, add, input } =
        yield* reapprovedSource;

      const active = input;
      yield* execute(editor.client, {
        ...add,
        commandId: randomUUID(),
        linkId: randomUUID(),
        target: { ...add.target, path: folder },
      });
      assert.equal(yield* history.source(machineId, { ...active, version: 3 }), null);
      assert.equal((yield* rpc(owner, approve)).outcome, "Denied");
    }),
  ),
);
