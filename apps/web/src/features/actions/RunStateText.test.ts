import { DateTime, Effect, Schema } from "effect";
import { TestClock } from "effect/testing";
import { Html } from "effect/ui/html";
import { HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { ActionRun, BatchId, RunId } from "@fleetfrog/protocol/domain/activity";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { RunStateText } from "./RunStateText.ts";

import type { ActionOutcome } from "@fleetfrog/protocol/domain/action";

const startedAt = DateTime.makeUnsafe("2026-10-26T12:00:00Z");

const base = {
  id: RunId.make("aaaaaaaa-0000-4000-8000-000000000001"),
  batchId: BatchId.make("bbbbbbbb-0000-4000-8000-000000000001"),
  machineId: MachineId.make("cccccccc-0000-4000-8000-000000000001"),
  machineName: "Studio",
  repositoryKey: RepositoryKey.make("remote:github.com/acme/shop"),
  repositoryName: "shop",
  path: "/work/shop",
  request: { _tag: "Fetch", path: "/work/shop" },
} satisfies Omit<ActionRun, "state">;

const RunStateView = Html.component({
  name: "RunStateView",
  props: Schema.Struct({ run: ActionRun }),
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: () => null,
  view: (h) => RunStateText(h, { run: h.props.run }),
});

const RunStateList = Html.component({
  name: "RunStateList",
  props: Schema.Struct({ runs: Schema.Array(ActionRun) }),
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: () => null,
  view: (h) =>
    h.ul.children(h.props.runs.map((run) => h.li.key(run.id).children(RunStateText(h, { run })))),
});

function finished(id: string, finishedAt: DateTime.Utc, outcome: ActionOutcome): ActionRun {
  return {
    ...base,
    id: RunId.make(id),
    state: { _tag: "Finished", startedAt, finishedAt, outcome },
  };
}

test("active runs show what the action is doing", () => {
  const queued = HtmlScene.start(RunStateView, {
    run: { ...base, state: { _tag: "Queued" } },
  });

  assert(queued.query(Locator.text("Waiting to fetch", { exact: true })));

  const running = HtmlScene.start(RunStateView, {
    run: {
      ...base,
      state: { _tag: "Running", startedAt, progress: "Receiving objects: 10%" },
    },
  });

  assert(running.query(Locator.text("Fetching: Receiving objects: 10%", { exact: true })));

  const runningWithoutProgress = HtmlScene.start(RunStateView, {
    run: { ...base, state: { _tag: "Running", startedAt, progress: null } },
  });

  assert(runningWithoutProgress.query(Locator.text("Fetching…", { exact: true })));
});

test("finished runs show the outcome summary and detail", () => {
  const failed = HtmlScene.start(RunStateView, {
    run: finished(base.id, startedAt, { _tag: "Failed", message: "The remote hung up" }),
  });

  assert(failed.query(Locator.text("Failed: The remote hung up")));

  const interrupted = HtmlScene.start(RunStateView, {
    run: finished(base.id, startedAt, { _tag: "Interrupted" }),
  });

  assert(interrupted.query(Locator.text("Interrupted: The agent disconnected before it finished")));

  const cancelled = HtmlScene.start(RunStateView, {
    run: finished(base.id, startedAt, { _tag: "Cancelled" }),
  });

  assert(cancelled.query(Locator.text("Cancelled", { exact: true })));
  assert.equal(cancelled.query(Locator.text(":")), undefined);
  assert.equal(cancelled.query(Locator.text("Interrupted")), undefined);
});

test(
  "each finished run shows its own completion time",
  testEffect(() =>
    Effect.gen(function* () {
      const now = DateTime.makeUnsafe("2026-10-26T14:00:00Z");
      const earlier = DateTime.makeUnsafe("2026-10-26T12:00:00Z");
      const later = DateTime.makeUnsafe("2026-10-26T13:30:00Z");
      yield* TestClock.setTime(DateTime.toEpochMillis(now));

      const play = yield* HtmlPlay.make(RunStateList, {
        runs: [
          finished("aaaaaaaa-0000-4000-8000-000000000001", earlier, {
            _tag: "Succeeded",
            result: { _tag: "Fetched" },
          }),
          finished("aaaaaaaa-0000-4000-8000-000000000002", later, { _tag: "Cancelled" }),
        ],
      });

      yield* play.expect(Locator.text("Fetched", { exact: true })).toExist();
      yield* play.expect(Locator.text("Cancelled", { exact: true })).toExist();
      yield* play.expect(Locator.text(" · ")).toHaveCount(2);
      yield* play.expect(Locator.tag("time")).toHaveCount(2);

      const times = play.root.all(Locator.tag("time"));
      const relative = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });

      assert.deepEqual(
        times.map((time) => time.attrs?.datetime),
        [DateTime.toDate(earlier).toISOString(), DateTime.toDate(later).toISOString()],
      );
      assert.deepEqual(
        times.map((time) => Locator.textOf(time)),
        [relative.format(-2, "hour"), relative.format(-30, "minute")],
      );
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
