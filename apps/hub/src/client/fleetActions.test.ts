import { randomUUID } from "node:crypto";

import { DateTime, Effect, Fiber, Option, Predicate, Schema, Stream } from "effect";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { overlapWrites } from "../persistence/testDatabase.ts";
import { fleetClientFor, fleetClient as setup } from "./testFleetClient.ts";
import { connect, reply } from "./testMcpClient.ts";

test(
  "an opt-in client can fetch, see the dashboard batch, cancel and check its outcome",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, owner, grant, commands } = yield* setup;
      const { tools, call } = yield* connect(grant.env);
      assert(tools.some((tool) => tool.name === "actions-run"));
      const page = reply(yield* call("actions-list", { area: "fetch", target: "all" }));
      assert(Predicate.isString(page.revision));
      assert.match(page.inputs, { Fetch: { properties: { target: { type: "string" } } } });

      const { batchId } = reply(
        yield* call("actions-run", {
          action: "Fetch",
          revision: page.revision,
          input: { target: "all" },
        }),
      );

      assert(Predicate.isString(batchId));

      const command = yield* commands.pipe(
        Stream.filter((c) => c._tag === "RunAction"),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );

      assert.deepEqual(command.request, { _tag: "Fetch", path: "/private-path/backend" });
      const { runId } = command;
      const other = yield* hub.signIn("other");
      const [entry] = (yield* hub.readActivity(owner)).entries;
      assert.match(entry, {
        _tag: "Batch",
        batch: {
          id: batchId,
          clientLabel: "Workshop",
          requestedBy: { name: "member", viaClient: true },
        },
      });
      assert(!JSON.stringify((yield* hub.readActivity(other)).entries).includes("Workshop"));
      const active = reply(yield* call("actions-list", { area: "batch", target: batchId }));
      assert.match(active.current, { runs: [{ id: runId, canCancel: true }] });
      assert(Predicate.isString(active.revision));
      const cancel = { action: "Cancel", input: { batchId, runId }, revision: active.revision };
      assert.equal(
        (yield* Effect.flip(
          grant.client("Act", { ...cancel, input: { batchId, runId: randomUUID() } }),
        ))._tag,
        "InvalidAction",
      );
      assert.equal((yield* grant.client("Act", cancel)).batchId, batchId);
      assert.deepEqual(
        yield* commands.pipe(
          Stream.filter((c) => c._tag === "CancelAction"),
          Stream.runHead,
          Effect.map(Option.getOrThrow),
        ),
        { _tag: "CancelAction", runId },
      );
      yield* hub.agent.ReportAction(
        {
          runId,
          update: {
            _tag: "Finished",
            outcome: { _tag: "Cancelled" },
            output: ["private command output"],
          },
        },
        hub.asMachine,
      );
      const finished = reply(yield* call("actions-list", { area: "batch", target: batchId }));
      assert.equal(finished.revision, undefined);
      assert.match(finished.current, {
        runs: [{ id: runId, state: { outcome: { _tag: "Cancelled" } } }],
      });
      assert(!JSON.stringify(finished).includes("private command output"));
      assert(!JSON.stringify(finished.current).includes("Workshop"));
      const stopped = yield* Effect.flip(grant.client("Act", cancel));
      assert(stopped._tag === "InvalidAction" && stopped.reason.includes("finished"));
      const activity = reply(yield* call("actions-list", { area: "activity" }));
      assert(JSON.stringify(activity.current).includes("CancellationRequested"));
      assert(!JSON.stringify(activity.current).includes("ClientConnected"));
      assert(!JSON.stringify(activity.current).includes("Workshop"));
    }),
  ),
);

test(
  "only clients with every permission can filter the full audit log",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, owner } = yield* fleetClientFor("admin");
      const grant = yield* hub.grant(owner, "read");
      const { call } = yield* connect(grant.env);
      const area = "activity";
      const clients = { area, kinds: ["Clients" as const] };

      const access = (
        revision: number,
        historyRead: boolean,
        settingsWrite: boolean,
        fleetActions = true,
      ) =>
        hub.rpc(owner, {
          _tag: "Update",
          id: grant.id,
          revision,
          label: "Audit client",
          projects: "all",
          fleetActions,
          historyRead,
          settingsWrite,
        });

      const limited = Effect.gen(function* () {
        for (const kind of ["Clients", "Sessions", "Projects"] as const) {
          assert.match(
            yield* Effect.flip(grant.client("Actions", { area, kinds: [kind], limit: 1 })),
            { _tag: "InvalidAction", reason: /Only Git and machine entries/ },
          );
        }

        const page = reply(yield* call("actions-list", { area, limit: 1 }));
        assert.match(page.current, { partial: true, entries: [], hasMore: false });
        assert(!JSON.stringify(page).includes("Audit client"));
      });

      assert.equal((yield* access(1, true, false)).outcome, "Success");
      yield* limited;
      assert.equal((yield* access(2, true, true)).outcome, "Success");
      yield* hub.sql`update hub_events set at='2026-09-01T12:00:00.000Z'`;
      const all = reply(yield* call("actions-list", clients));

      const readPage = Schema.decodeUnknownEffect(
        Schema.Struct({
          entries: Schema.Array(Schema.Json),
          next: Schema.optionalKey(Schema.String),
          partial: Schema.Boolean,
        }),
      );

      const expected = yield* readPage(all.current);
      assert(expected.entries.length > 1);
      let before: string | undefined;

      for (const entry of expected.entries) {
        const page = yield* readPage(
          reply(yield* call("actions-list", { ...clients, limit: 1, ...(before && { before }) }))
            .current,
        );

        assert.equal(page.partial, false);
        assert.deepEqual(page.entries, [entry]);
        before = page.next;
      }

      assert.equal(before, undefined);
      assert(JSON.stringify(all.current).includes("ClientConnected"));
      assert.match(
        reply(yield* call("actions-list", { ...clients, before: "2000-01-01T00:00:00.000Z" }))
          .current,
        { entries: [] },
      );
      const { sql } = hub;

      const [, revoked] = yield* overlapWrites(
        sql`lock table action_batches in access exclusive mode`,
        Effect.flip(grant.client("Actions", { area })),
        sql`update project_grants set history_read=false where id=${grant.id}`,
      ).pipe(Effect.provide(hub.database));

      assert.equal(revoked._tag, "Denied");

      yield* limited;
      assert.equal((yield* access(3, true, true, false)).outcome, "Success");
      assert.match(yield* Effect.flip(grant.client("Actions", { area })), { _tag: "Denied" });
      assert.equal((yield* access(4, true, true)).outcome, "Success");
      yield* hub.sql`update users set role='user' where id=(select owner from project_grants where id=${grant.id})`;
      yield* limited;
    }),
  ),
);

test(
  "a stale cached checkout, an unplugged drive and revoked access all stop dispatch",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, machineId, grant, owner, review, fetch, access } = yield* setup;
      const revision = yield* review("fetch", "all");
      const editor = yield* hub.grant(owner, "edit");
      assert.equal(
        (yield* Effect.flip(
          editor.client("Act", { action: "Fetch", input: { target: "all" }, revision }),
        ))._tag,
        "Denied",
      );
      assert.equal((yield* Effect.flip(grant.client("Actions", { area: "repos" })))._tag, "Denied");
      assert.equal(
        (yield* Effect.flip(
          grant.client("Act", {
            action: "Fetch",
            input: { target: "all", discardChanges: true },
            revision,
          }),
        ))._tag,
        "InvalidAction",
      );
      const [checkout] = (yield* hub.checkouts.onMachine(machineId)).values();
      assert(checkout);
      yield* hub.checkouts.apply({
        machineId,
        changed: [
          { ...checkout, identity: { _tag: "Remote", host: "example.test", path: "other" } },
        ],
        removedPaths: [],
      });
      assert.equal((yield* Effect.flip(fetch(revision)))._tag, "ActionChanged");
      yield* hub.checkouts.apply({
        machineId,
        changed: [],
        removedPaths: [],
        unavailablePaths: [checkout.path],
      });
      const failure = yield* Effect.flip(fetch(revision));
      assert.match(failure, { _tag: "InvalidAction", unavailable: true });
      assert(failure._tag === "InvalidAction" && failure.reason.includes("unavailable"));
      yield* hub.scan("orchard");
      assert.equal((yield* access(2, false)).outcome, "Success");
      assert.equal((yield* Effect.flip(fetch(revision)))._tag, "Denied");
      assert.equal(
        (yield* Effect.flip(grant.client("Actions", { area: "activity" })))._tag,
        "Denied",
      );
      assert(!(yield* hub.readActivity(owner)).entries.some((entry) => entry._tag === "Batch"));
    }),
  ),
);

test(
  "machine readings and rescan use the connected agent without granting session access",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, grant, owner, commands, machineId, review } = yield* setup;
      const revision = yield* review("rescan", machineId);
      yield* grant.client("Act", { action: "Rescan", input: { machineId }, revision });

      const refresh = yield* commands.pipe(
        Stream.filter((c) => c._tag === "Refresh"),
        Stream.runHead,
      );

      assert(Option.isSome(refresh));
      assert.match((yield* hub.readActivity(owner)).entries[0], {
        event: { _tag: "RescanRequested", machineId },
        detail: { viaClient: "Workshop" },
      });

      yield* hub.agent.ReportUsage(
        {
          usage: {
            cpuUsedShare: 0.25,
            gpuUsedShare: 0.5,
            memoryUsedBytes: 1024,
            loadAverage: [1, 2, 3],
            disks: [],
            sampledAt: yield* DateTime.now,
          },
        },
        hub.asMachine,
      );
      const { call } = yield* connect(grant.env);

      for (const area of ["hour", "day", "week"]) {
        assert.match((yield* grant.client("Actions", { area, target: machineId })).current, {
          readings: [{ gpu: 0.5 }],
        });
      }

      assert.match(
        reply(yield* call("actions-list", { area: "hour", target: machineId })).current,
        { readings: [{ gpu: 0.5 }] },
      );
      assert.deepEqual(
        (yield* grant.client("Actions", { area: "disks", target: machineId })).current,
        [],
      );

      const live = yield* grant
        .client("Actions", { area: "live", target: machineId })
        .pipe(Effect.forkScoped);

      yield* commands.pipe(
        Stream.filter((c) => c._tag === "Configure" && c.schedule.liveUsageSeconds !== undefined),
        Stream.runHead,
      );
      yield* hub.agent.ReportLiveUsage(
        { usage: { cpuUsedShare: 0.25, memoryUsedBytes: 1024, loadAverage: [1, 2, 3] } },
        hub.asMachine,
      );
      assert.match((yield* Fiber.join(live)).current, { machineId, usage: { cpuUsedShare: 0.25 } });
    }),
  ),
);

test(
  "batch fetch reports unavailable copies and honours the machine's Git policy",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, machineId, grant, review, fetch } = yield* setup;
      const [checkout] = (yield* hub.checkouts.onMachine(machineId)).values();
      assert(checkout);
      const away = "/offline/checkout";
      yield* hub.checkouts.apply({
        machineId,
        changed: [{ ...checkout, path: away }],
        removedPaths: [],
      });
      yield* hub.checkouts.apply({
        machineId,
        changed: [],
        removedPaths: [],
        unavailablePaths: [away],
      });
      yield* hub.agents.advertise({
        machineId,
        capabilities: { allowedTiers: [], policyReadable: true, updatesItself: false },
      });
      yield* hub.feed.invalidate;
      const revision = yield* review("fetch", "all");

      const failure = yield* Effect.flip(
        grant.client("Act", {
          action: "Fetch",
          input: { target: "all", machineId, path: away },
          revision,
        }),
      );

      assert.match(failure, { _tag: "InvalidAction", unavailable: true });
      assert(failure._tag === "InvalidAction" && failure.reason.includes("unavailable"));
      const result = yield* fetch(revision);
      assert(result.batchId);
      assert.match(result.result, { unavailable: [{ path: away }] });
      const detail = yield* grant.client("Actions", { area: "batch", target: result.batchId });
      assert.match(detail.current, {
        batch: { counts: { Skipped: 2 } },
        runs: [
          {
            path: away,
            state: { outcome: { _tag: "Skipped", reason: { _tag: "CheckoutUnavailable" } } },
          },
          {
            path: checkout.path,
            state: { outcome: { _tag: "Skipped", reason: { _tag: "NotAllowed", tier: "git" } } },
          },
        ],
      });
    }),
  ),
);

test(
  "revocation while Activity waits for batches stops the response",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, grant } = yield* setup;
      const { sql } = hub;

      const [, error] = yield* overlapWrites(
        sql`lock table action_batches in access exclusive mode`,
        Effect.flip(grant.client("Actions", { area: "activity" })),
        sql`update project_grants set fleet_actions = false where id = ${grant.id}`,
      ).pipe(Effect.provide(hub.database));

      assert.equal(error._tag, "Denied");
    }),
  ),
);

for (const change of ["replacement", "removed selection", "linked origin change"]) {
  test(
    "a report waiting for fetch to commit stops dispatch after a " + change,
    liveEffect(() =>
      Effect.gen(function* () {
        const { hub, grant, machineId, review, fetch, reportDuringDispatch } = yield* setup;
        const [checkout] = (yield* hub.checkouts.onMachine(machineId)).values();
        assert(checkout);

        const linked = {
          ...checkout,
          path: "/work/linked",
          worktree: { _tag: "Linked", mainPath: checkout.path } as const,
        };

        if (change !== "replacement") {
          yield* hub.checkouts.apply({ machineId, changed: [linked], removedPaths: [] });
          yield* hub.feed.invalidate;
        }

        const revision = yield* review("fetch", "all");

        const report = hub.checkouts.apply({
          machineId,
          changed:
            change === "removed selection"
              ? []
              : [
                  {
                    ...(change === "linked origin change" ? linked : checkout),
                    identity: { _tag: "Remote", host: "example.test", path: "new" },
                    originUrl: "https://example.test/new",
                  },
                ],
          removedPaths: change === "removed selection" ? [linked.path] : [],
        });

        const result = yield* reportDuringDispatch(
          report,
          change === "removed selection"
            ? grant.client("Act", {
                action: "Fetch",
                input: { target: "all", machineId, path: linked.path },
                revision,
              })
            : fetch(revision),
        );

        assert(result.batchId);
        const detail = yield* grant.client("Actions", { area: "batch", target: result.batchId });
        assert.match(detail.current, {
          runs: [
            { state: { outcome: { _tag: "Skipped", reason: { _tag: "ChangedSinceInspection" } } } },
          ],
        });
      }),
    ),
  );
}

test(
  "a replacement connection cannot receive a rescan while its audit entry is pending",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, grant, machineId, review } = yield* setup;
      const revision = yield* review("rescan", machineId);

      const [, error] = yield* overlapWrites(
        hub.sql`lock table hub_events in share mode`,
        Effect.flip(grant.client("Act", { action: "Rescan", input: { machineId }, revision })),
        hub.agents.connect({
          machineId,
          capabilities: { allowedTiers: ["git"], policyReadable: true, updatesItself: false },
        }),
      ).pipe(Effect.provide(hub.database));

      assert.equal(error._tag, "ActionChanged");
    }),
  ),
);

test(
  "no rescan or cancellation reaches the agent if committing the audit request fails",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, grant, machineId, review, fetch, commands } = yield* setup;
      const { sql } = hub;
      const revision = yield* review("fetch", "all");
      const { batchId } = yield* fetch(revision);
      assert(batchId);

      yield* sql`create function refuse_audit() returns trigger language plpgsql as
        'begin raise exception ''disk full'' using errcode = ''53100''; end'`;
      yield* sql`create constraint trigger refuse_audit after insert on hub_events
        deferrable initially deferred for each row execute function refuse_audit()`;

      yield* Effect.flip(
        grant.client("Act", {
          action: "Rescan",
          input: { machineId },
          revision: yield* review("rescan", machineId),
        }),
      );
      yield* Effect.flip(
        grant.client("Act", {
          action: "Cancel",
          input: { batchId },
          revision: yield* review("batch", batchId),
        }),
      );
      yield* fetch(revision);

      const sent = yield* commands.pipe(
        Stream.filter(
          (c) => c._tag === "RunAction" || c._tag === "Refresh" || c._tag === "CancelAction",
        ),
        Stream.map((c) => c._tag),
        Stream.take(2),
        Stream.runCollect,
      );

      assert.deepEqual(sent, ["RunAction", "RunAction"]);
    }),
  ),
);

const twoCopies = Effect.gen(function* () {
  const client = yield* setup;
  const { hub, machineId } = client;
  const [copy] = (yield* hub.checkouts.onMachine(machineId)).values();
  assert(copy);
  const other = { ...copy, path: "/work/second" };
  yield* hub.checkouts.apply({ machineId, changed: [other], removedPaths: [] });
  yield* hub.feed.invalidate;

  return { ...client, copy, other };
});

for (const target of ["batch", "run"]) {
  test(
    "cancel a busy " + target + " after one fetch starts and another finishes",
    liveEffect(() =>
      Effect.gen(function* () {
        const { hub, grant, commands, review, fetch } = yield* twoCopies;
        const { batchId } = yield* fetch(yield* review("fetch", "all"));
        assert(batchId);

        const [first, last] = yield* commands.pipe(
          Stream.filter((c) => c._tag === "RunAction"),
          Stream.take(2),
          Stream.runCollect,
        );

        assert(first && last);
        const revision = yield* review("batch", batchId);
        yield* hub.agent.ReportAction(
          {
            runId: first.runId,
            update: { _tag: "Finished", outcome: { _tag: "Cancelled" }, output: [] },
          },
          hub.asMachine,
        );
        yield* hub.agent.ReportAction(
          { runId: last.runId, update: { _tag: "Started" } },
          hub.asMachine,
        );
        const input = target === "run" ? { batchId, runId: last.runId } : { batchId };
        yield* grant.client("Act", { action: "Cancel", revision, input });

        const cancel = yield* commands.pipe(
          Stream.filter((c) => c._tag === "CancelAction"),
          Stream.runHead,
          Effect.map(Option.getOrThrow),
        );

        assert.equal(cancel.runId, last.runId);
      }),
    ),
  );
}

test(
  "a background status update leaves the fetch selection valid",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, machineId, copy, review, fetch } = yield* twoCopies;
      const revision = yield* review("fetch", "all");
      yield* hub.checkouts.apply({
        machineId,
        changed: [
          { ...copy, status: { _tag: "Failed", message: "Status changed while scanning" } },
        ],
        removedPaths: [],
      });
      assert((yield* fetch(revision)).batchId);
    }),
  ),
);

test(
  "fetch skips a changed origin but still sends the other reviewed clone",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, machineId, grant, commands, copy, other, review, fetch } = yield* twoCopies;
      const revision = yield* review("fetch", "all");
      yield* hub.checkouts.apply({
        machineId,
        changed: [{ ...copy, originUrl: "https://example.test/replacement" }],
        removedPaths: [],
      });
      const { batchId } = yield* fetch(revision);
      assert(batchId);
      const detail = yield* grant.client("Actions", { area: "batch", target: batchId });
      assert.match(detail.current, {
        runs: [
          {
            path: copy.path,
            state: { outcome: { _tag: "Skipped", reason: { _tag: "ChangedSinceInspection" } } },
          },
          { path: other.path, state: { _tag: "Queued" } },
        ],
      });

      const sent = yield* commands.pipe(
        Stream.filter((c) => c._tag === "RunAction"),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );

      assert.deepEqual(sent.request, { _tag: "Fetch", path: other.path });
    }),
  ),
);

test(
  "a conflicting origin outside the reviewed repo tells the client to rescan",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, machineId, grant, copy } = yield* twoCopies;
      const [repository] = (yield* hub.feed.current("user")).repositories;
      assert(repository);

      yield* hub.checkouts.apply({
        machineId,
        changed: [
          {
            ...copy,
            path: "/work/linked",
            worktree: { _tag: "Linked", mainPath: copy.path },
            identity: { _tag: "Remote", host: "example.test", path: "replacement" },
            originUrl: "https://example.test/replacement",
          },
        ],
        removedPaths: [],
      });
      yield* hub.feed.invalidate;

      const target = repository.key;
      const page = yield* grant.client("Actions", { area: "fetch", target });
      assert(page.revision);
      assert.match(page.current, [
        {
          path: copy.path,
          blocked:
            "The worktrees report different origins. Rescan the machine before trying again.",
        },
        { blocked: null },
      ]);

      const failure = yield* Effect.flip(
        grant.client("Act", {
          action: "Fetch",
          input: { target, machineId, path: copy.path },
          revision: page.revision,
        }),
      );

      assert(failure._tag === "InvalidAction" && /rescan/i.test(failure.reason));

      yield* hub.checkouts.apply({ machineId, changed: [], removedPaths: ["/work/linked"] });
      yield* hub.feed.invalidate;

      const stale = yield* Effect.flip(
        grant.client("Act", {
          action: "Fetch",
          input: { target, machineId, path: copy.path },
          revision: page.revision,
        }),
      );

      assert.equal(stale._tag, "ActionChanged");
    }),
  ),
);

test(
  "a machine whose agent doesn't report repos can't be rescanned",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, grant, machineId, review } = yield* setup;
      const { machines } = hub;
      const { info } = yield* machines.find(machineId);
      yield* machines.recordConnection({ machineId, info: { ...info, supports: [] } });

      assert.match(yield* grant.client("Actions", { area: "rescan", target: machineId }), {
        current: { blocked: "The agent on this machine doesn't report repos." },
        help: "The agent on this machine doesn't report repos.",
      });

      const refused = yield* Effect.flip(
        grant.client("Act", {
          action: "Rescan",
          input: { machineId },
          revision: yield* review("rescan", machineId),
        }),
      );

      assert.match(refused, {
        _tag: "InvalidAction",
        reason: "The agent on this machine doesn't report repos.",
      });
    }),
  ),
);
