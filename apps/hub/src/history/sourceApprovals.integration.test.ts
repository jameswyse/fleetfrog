import { randomUUID } from "node:crypto";

import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { HistorySources } from "@fleetfrog/protocol/dashboard/history";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { execute } from "../client/testInstallation.ts";
import { overlapWrites } from "../persistence/testDatabase.ts";
import { approveClaude, folder, orchard, decodeApproval, setup, header } from "./testHistory.ts";

const replacedCheckout = Effect.gen(function* () {
  const hub = yield* setup;
  const { history, machineId, scan, key, owner, rpc, approve } = hub;
  const { source } = yield* approveClaude(hub);
  const claude = { source, version: 3 };
  const codex = { source: key.source, version: 3 };
  assert.match(yield* history.source(machineId, claude), { folder });
  assert.match(yield* history.source(machineId, codex), { folder });
  yield* scan("console");
  assert.equal(yield* history.source(machineId, claude), null);
  assert.equal(yield* history.source(machineId, codex), null);

  yield* execute(hub.editor.client, {
    _tag: "Link",
    projectId: hub.project,
    key: "remote:example.test/console",
    purpose: "Dashboard",
    commandId: randomUUID(),
    linkId: randomUUID(),
  });

  return { history, machineId, claude, codex, owner, rpc, approve, key, scan };
});

test(
  "linking the replacement repository does not transfer either tool's approval",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, claude, codex, owner, rpc, approve } = yield* replacedCheckout;

      assert.equal(yield* history.source(machineId, claude), null);
      assert.equal(yield* history.source(machineId, codex), null);
      assert.equal((yield* rpc(owner, approve)).outcome, "Denied");
    }),
  ),
);

test(
  "replacing an approval requires stopping it and leaves the other tool tied to the old repository",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, claude, codex, owner, rpc, approve, key, scan } =
        yield* replacedCheckout;

      const replacement = { ...approve, repository: "remote:example.test/console" };
      assert.equal((yield* rpc(owner, replacement)).outcome, "Conflict");
      assert.equal((yield* rpc(owner, { _tag: "Stop", source: codex.source })).outcome, "Success");
      const next = yield* rpc(owner, replacement);
      const saved = yield* decodeApproval(next.value);
      assert.notEqual(saved.source, key.source);
      assert.match(yield* history.source(machineId, { ...saved, version: 3 }), { folder });

      yield* scan("orchard");
      assert.equal(yield* history.source(machineId, { ...saved, version: 3 }), null);
      assert.match(yield* history.source(machineId, claude), { folder });
      assert.equal(yield* history.source(machineId, codex), null);
    }),
  ),
);

const approvedTools = Effect.gen(function* () {
  const hub = yield* setup;
  const { history, machineId, key, rpc, owner, position, approve, project } = hub;
  const claude = yield* approveClaude(hub);

  return { hub, history, machineId, key, rpc, owner, position, approve, project, claude };
});

test(
  "each tool has a distinct approval that retries reuse",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, key, rpc, owner, approve, claude } = yield* approvedTools;

      assert.notEqual(claude.source, key.source);
      assert.equal((yield* approveClaude(hub)).source, claude.source);
      const listed = yield* rpc(owner, { _tag: "Sources" });

      const sources = yield* Schema.decodeUnknownEffect(HistorySources)(listed.value);

      assert.equal(sources.length, 2);
      assert.match(
        sources.find((row) => row.id === claude.source),
        { tool: "claude-code", active: true, repository: orchard },
      );
      assert.match(
        sources.find((row) => row.id === key.source),
        { tool: "codex", active: true, repository: orchard },
      );
      const retry = yield* rpc(owner, approve);
      assert.deepEqual(retry.value, { source: key.source });
    }),
  ),
);

test(
  "approval requires a repository and a recognised tool",
  liveEffect(() =>
    Effect.gen(function* () {
      const { rpc, owner, approve } = yield* setup;

      assert.equal((yield* rpc(owner, { ...approve, repository: undefined })).outcome, "Defect");
      assert.equal((yield* rpc(owner, { ...approve, tool: "other" })).outcome, "Defect");
      assert.equal((yield* rpc(owner, { ...approve, tool: undefined })).outcome, "Defect");
    }),
  ),
);

test(
  "source lookup requires the protocol version and identifies the approved tool",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, claude, project, key } = yield* approvedTools;

      const lookup = { source: claude.source };
      assert.deepEqual(yield* history.source(machineId, lookup), { _tag: "Unavailable" });
      assert.match(yield* history.source(machineId, { ...lookup, version: 3 }), {
        tool: "claude-code",
        project,
        folder,
      });
      assert.match(yield* history.source(machineId, { version: 3, source: key.source }), {
        tool: "codex",
        project,
        folder,
      });
    }),
  ),
);

test(
  "a mismatched tool or version cannot preview or write a recording",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, claude, key, position } = yield* approvedTools;

      for (const wrong of [
        { ...key, source: claude.source },
        { ...claude, source: key.source },
        { ...key, version: 3 },
        { ...claude, version: 2 },
        { ...claude, tool: "codex" },
      ]) {
        assert.equal((yield* history.position(machineId, wrong))._tag, "Denied");
        assert.equal(
          (yield* history.append(machineId, { ...wrong, position, target: 1, pieces: [header] }))
            ._tag,
          "Denied",
        );
      }
    }),
  ),
);

test(
  "stopping Claude Code leaves the Codex source available",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, claude, key, rpc, owner } = yield* approvedTools;

      assert.equal((yield* rpc(owner, { _tag: "Stop", source: claude.source })).outcome, "Success");
      assert.equal((yield* history.position(machineId, claude))._tag, "Denied");
      assert.equal((yield* history.position(machineId, key))._tag, "Position");
    }),
  ),
);

test(
  "an unrelated project cannot make a saved source available after its project disappears",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, key, database } = yield* setup;
      yield* SqlClient.SqlClient.use(
        (sql) =>
          sql`update history_sources set project=${randomUUID()}, folder='/older' where id=${key.source}`,
      ).pipe(Effect.provide(database));

      assert.equal(yield* history.source(machineId, { version: 3, source: key.source }), null);
    }),
  ),
);

test(
  "stopping an import while the agent waits for checkouts withholds the source",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, machineId, key, database } = yield* setup;
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;

        const [, source] = yield* overlapWrites(
          sql`lock table checkouts in access exclusive mode`,
          history.source(machineId, { version: 3, source: key.source }),
          sql`update history_sources set active=false where id=${key.source}`,
        );

        assert.equal(source, null);
      }).pipe(Effect.provide(database));
    }),
  ),
);

test(
  "a newly discovered nested checkout can be imported only with its own approval",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, checkouts, machineId, key, create, editor, owner, rpc, approve } =
        yield* setup;

      const [parent] = yield* checkouts.all;
      assert(parent);
      const nested = folder + "/admin";
      yield* checkouts.apply({
        machineId,
        changed: [
          {
            ...parent.checkout,
            identity: { _tag: "Remote", host: "example.test", path: "admin" },
            path: nested,
            directoryName: "admin",
          },
        ],
        removedPaths: [],
      });

      const source = yield* history.source(machineId, { version: 3, source: key.source });
      assert(source && "conflicts" in source);
      assert.deepEqual(source.conflicts, [nested]);

      const project = randomUUID();
      yield* create(project, editor.client, "remote:example.test/admin");

      const child = yield* rpc(owner, {
        ...approve,
        project,
        folder: nested,
        repository: "remote:example.test/admin",
      });

      assert.equal(child.outcome, "Success");

      const approved = yield* history.source(machineId, {
        ...(yield* decodeApproval(child.value)),
        version: 3,
      });

      assert(approved && "folder" in approved);
      assert.equal(approved.folder, nested);
      assert.equal(approved.project, project);
    }),
  ),
);

test(
  "retrying an approval returns the same source so stopping it closes access",
  liveEffect(() =>
    Effect.gen(function* () {
      const { history, rpc, machineId, key, owner, approve } = yield* setup;
      const retry = yield* rpc(owner, approve);
      assert.deepEqual(retry.value, { source: key.source });
      assert.equal((yield* rpc(owner, { _tag: "Stop", source: key.source })).outcome, "Success");
      assert.equal(yield* history.source(machineId, { version: 3, source: key.source }), null);
      const next = yield* rpc(owner, approve);

      const { source } = yield* decodeApproval(next.value);

      assert.notEqual(source, key.source);
    }),
  ),
);
