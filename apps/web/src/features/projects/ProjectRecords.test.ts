import { Effect, Layer } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { orchard, snapshot, testSessionHub } from "../sessions/testSessions.ts";
import { ProjectRecords } from "./ProjectRecords.ts";

test(
  "the preview limits current records, confirms only current results and names the result a deletion restores",
  testEffect(() =>
    Effect.gen(function* () {
      const hub = yield* testSessionHub;
      const projectId = orchard;
      const recordId = crypto.randomUUID();

      const result = {
        projectId,
        recordId,
        kind: "result",
        title: "Revision seven fits",
        explanation: null,
        source: null,
        recordedBy: null,
        recordedAt: "2026-01-01T00:00:00Z",
        confirmedAt: null,
        replacedBy: null,
        library: null,
      } as const;

      hub.records.push(
        result,
        ...Array.from({ length: 5 }, (_, index) => ({
          ...result,
          kind: "decision" as const,
          recordId: crypto.randomUUID(),
          title: `Decision ${index}`,
        })),
        {
          ...result,
          recordId: crypto.randomUUID(),
          title: "Revision six fits",
          replacedBy: recordId,
        },
      );

      const play = yield* HtmlPlay.make(ProjectRecords, {
        owner: "tester",
        projectId,
        machines: snapshot.machines,
      }).pipe(Effect.provide(yield* Layer.build(hub.layer)));

      const button = (name: string) => HtmlLocator.role("button", { name });
      yield* play.expect(HtmlLocator.role("list")).toExist();
      assert.equal(play.root.all(HtmlLocator.role("listitem")).length, 5);
      yield* play.click(button("Show earlier"));
      assert.equal(play.root.all(HtmlLocator.role("listitem")).length, 7);
      assert(!play.root.query(button("Confirm Revision six fits")));
      yield* play.click(button("Confirm Revision seven fits"));
      yield* TestHost.settle;
      yield* play.click(button("Delete Revision seven fits"));
      assert(play.root.query(Locator.text('This puts "Revision six fits" back in force.')));
      yield* play.click(button("Delete record"));
      yield* TestHost.settle;
      const payload = { projectId, recordId };
      assert.deepEqual(
        hub.requests.filter(({ tag }) => tag !== "ListGrants"),
        [
          { tag: "ConfirmRecord", payload },
          { tag: "DeleteRecord", payload },
        ],
      );
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
