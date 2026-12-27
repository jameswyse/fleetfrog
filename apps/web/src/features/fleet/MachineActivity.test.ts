import { DateTime, Effect, Layer, Queue } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { Hub } from "#/rpc/Hub.ts";
import { testDashboard } from "#/rpc/testDashboard.ts";
import { BatchId, type ActionBatch } from "@fleetfrog/protocol/domain/activity";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { pumpSession, studio, testSessionHub } from "../sessions/testSessions.ts";
import { MachineActivity } from "./MachineActivity.ts";

const machineId = MachineId.make(studio);
const search = { machines: [machineId] };

const batch: ActionBatch = {
  id: BatchId.make("bbbbbbbb-0000-4000-8000-000000000001"),
  scope: { _tag: "Repository", repositoryName: "Orchard" },
  kind: "Fetch",
  requestedAt: DateTime.makeUnsafe(0),
  finishedAt: null,
  requestedBy: null,
  machineNames: ["Studio"],
  counts: {
    Queued: 0,
    Running: 1,
    Succeeded: 0,
    Failed: 0,
    Skipped: 0,
    Interrupted: 0,
    Cancelled: 0,
    MachineOffline: 0,
  },
};

test(
  "machine activity asks only for recent entries on that machine and links to their source pages",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, requests, write } = yield* testDashboard;
      const sessions = yield* testSessionHub;

      const context = yield* Layer.build(
        Layer.mergeAll(Layer.mock(Hub, hub), sessions.ownerLayer, TestHost.layer()),
      );

      const play = yield* HtmlPlay.make(MachineActivity, {
        machineId,
        owner: "owner",
      }).pipe(Effect.provide(context));

      const request = yield* Queue.take(requests);
      assert.match(request, {
        tag: "WatchActivity",
        payload: { limit: 4, filter: { machineIds: [machineId], kinds: ["Git"] } },
      });
      yield* write({
        _tag: "Chunk",
        requestId: request.id,
        clientId: 0,
        values: [{ entries: [{ _tag: "Batch", batch }], hasMore: false }],
      });
      yield* TestHost.settle.pipe(Effect.provide(context));

      assert.match(
        sessions.requests.find(({ tag }) => tag === "Sessions"),
        {
          payload: { machines: [machineId], limit: 4, order: "active", startedBy: null },
        },
      );

      const link = (name: string | RegExp) =>
        play.root.query(HtmlLocator.role("link", { name }))?.attrs?.href;

      assert.equal(link("Audit log"), AppRoute.AuditLog.href({ search }));
      assert.equal(
        link(/fetch.*orchard/i),
        AppRoute.AuditLog.href({ search: { ...search, batch: batch.id } }),
      );
      assert.equal(link("All sessions"), AppRoute.Sessions.href({ search }));
      assert.equal(link(/pump/i), AppRoute.Session.href({ params: { session: pumpSession } }));
    }),
  ),
);
