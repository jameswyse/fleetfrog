import { randomUUID } from "node:crypto";

import { Effect, Schema, Stream } from "effect";
import { assert, test } from "ubqtest";

import { TrashId } from "@fleetfrog/protocol/domain/trash";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { cleanupClient } from "../client/testCleanupClient.ts";
import { approvalPage, receiptOf, waiting } from "./testApprovals.ts";

import type { ActionOutcome } from "@fleetfrog/protocol/domain/action";
import type { RunId } from "@fleetfrog/protocol/domain/activity";

const Listed = Schema.Array(Schema.Struct({ name: Schema.String, item: Schema.JsonObject }));

const setup = Effect.gen(function* () {
  const client = yield* cleanupClient;
  const { hub, owner, copy, machineId, list, act } = client;

  const trashed = (name: string) => ({
    id: TrashId.make(randomUUID()),
    originalPath: `/private-path/${name}`,
    identity: copy.identity,
    directoryName: name,
    branch: "main",
    lastCommit: { sha: "f00dcafe99", subject: "Fix the gate", committedAt: hub.now },
    trashedAt: hub.now,
    sizeBytes: 5000,
    worktrees: [{ originalPath: "/private-path/pruning", trashedPath: "/trash/pruning" }],
  });

  const report = (...items: ReadonlyArray<ReturnType<typeof trashed>>) =>
    hub.agent
      .Report({ report: { _tag: "Trash", items } }, hub.asMachine)
      .pipe(Effect.andThen(hub.feed.invalidate));

  const ask = Effect.gen(function* () {
    const page = yield* list("empty-trash", "all");
    const listed = yield* Schema.decodeUnknownEffect(Listed)(page.current);
    assert(page.revision);

    return yield* receiptOf(
      yield* act(
        "EmptyTrash",
        { target: "all", items: listed.map(({ item }) => ({ machineId, item })) },
        page.revision,
      ),
    );
  });

  const finish = (runId: RunId, outcome: ActionOutcome) =>
    hub.agent.ReportAction(
      { runId, update: { _tag: "Finished", outcome, output: [] } },
      hub.asMachine,
    );

  return { ...client, trashed, report, ask, finish, page: approvalPage(hub, owner) };
});

test(
  "only the items on the page go for good, and something trashed later stays",
  liveEffect(() =>
    Effect.gen(function* () {
      const { trashed, report, ask, page, commands, list, finish } = yield* setup;
      const shed = trashed("shed");
      yield* report(shed);
      const { requestId } = yield* ask;
      yield* report(shed, trashed("later"));

      const shown = waiting(yield* page.show(requestId));
      assert.match(shown, {
        name: "2 items in the Trash",
        machine: /.+/,
        problem: null,
        findings: {
          _tag: "EmptyTrash",
          alreadyGone: 0,
          items: [
            {
              kind: "Checkout",
              name: "/private-path/shed",
              commit: "f00dcaf Fix the gate",
              worktrees: ["/private-path/pruning"],
            },
            { kind: "Stash", name: "Old fence", folder: "/private-path/backend" },
          ],
        },
      });

      assert.equal((yield* page.approve(requestId, shown.revision))._tag, "Running");

      const sent = yield* commands.pipe(
        Stream.filter((command) => command._tag === "RunAction"),
        Stream.take(2),
        Stream.runCollect,
      );

      assert.deepEqual(
        new Set(sent.map(({ request }) => JSON.stringify(request))),
        new Set(
          [
            { _tag: "Checkout", id: shed.id },
            { _tag: "Stash", path: "/private-path/backend", ref: "refs/fleetfrog/stashes/c3" },
          ].map((target) => JSON.stringify({ _tag: "Purge", target })),
        ),
      );

      const [first, second] = sent;
      assert(first && second);
      yield* finish(first.runId, { _tag: "Succeeded", result: { _tag: "Purged" } });
      assert.equal((yield* page.show(requestId))._tag, "Running");
      assert.match((yield* list("requests")).current, [{ requestId, state: "Running" }]);
      yield* finish(second.runId, { _tag: "Failed", message: "It holds another repo." });
      assert.match(yield* page.show(requestId), {
        _tag: "Finished",
        outcome: { _tag: "Failed" },
        done: 1,
        kept: 1,
      });
      assert.match((yield* list("requests")).current, [{ requestId, state: "Failed" }]);
    }),
  ),
);

test(
  "a deletion that may have started is what the page reports, whatever was skipped first",
  liveEffect(() =>
    Effect.gen(function* () {
      const { trashed, report, ask, page, commands, finish } = yield* setup;
      yield* report(trashed("shed"));
      const skipped = { _tag: "Skipped", reason: { _tag: "NotInTrash" } } as const;
      const interrupted = { _tag: "Interrupted" } as const;

      for (const outcomes of [
        [skipped, interrupted],
        [interrupted, skipped],
      ] as const) {
        const { requestId } = yield* ask;
        const { revision } = waiting(yield* page.show(requestId));
        yield* page.approve(requestId, revision);

        yield* commands.pipe(
          Stream.filter((command) => command._tag === "RunAction"),
          Stream.zip(Stream.fromIterable(outcomes)),
          Stream.runForEach(([{ runId }, outcome]) => finish(runId, outcome)),
        );

        assert.match(yield* page.show(requestId), {
          _tag: "Finished",
          outcome: interrupted,
          done: 0,
        });
      }
    }),
  ),
);

test(
  "an item restored before the decision drops off the page, which asks for another look",
  liveEffect(() =>
    Effect.gen(function* () {
      const { trashed, report, ask, page } = yield* setup;
      yield* report(trashed("shed"));
      const { requestId } = yield* ask;
      const { revision } = waiting(yield* page.show(requestId));
      yield* report();

      const refused = waiting(yield* page.approve(requestId, revision));
      assert.match(refused, {
        name: "stash Old fence",
        findings: { alreadyGone: 1, items: [{ kind: "Stash" }] },
      });
    }),
  ),
);

test(
  "a copy in the Trash can be deleted for good, but not restored, once Repositories is off",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, trashed, report, ask, list, page } = yield* setup;
      yield* report(trashed("shed"));
      yield* hub.sql`update machines set has_repositories=false`;
      yield* hub.feed.invalidate;

      assert.match((yield* list("restore", "all")).current, [{ blocked: /Turn on Repositories/ }]);
      assert.match((yield* list("empty-trash", "all")).current, [{ blocked: null }]);
      const { requestId } = yield* ask;
      assert.match(waiting(yield* page.show(requestId)), { problem: null });
    }),
  ),
);
