import { DateTime, Schema } from "effect";
import { Html } from "effect/ui/html";
import { HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { ActionRun, BatchId, RunId } from "@fleetfrog/protocol/domain/activity";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";

import { RunActivity } from "./RunActivity.ts";

const startedAt = DateTime.makeUnsafe("2026-10-26T12:00:00Z");

const base = {
  id: RunId.make("aaaaaaaa-0000-4000-8000-000000000001"),
  batchId: BatchId.make("bbbbbbbb-0000-4000-8000-000000000001"),
  machineId: MachineId.make("cccccccc-0000-4000-8000-000000000001"),
  machineName: "Studio",
  repositoryKey: RepositoryKey.make("remote:github.com/acme/shop"),
  repositoryName: "shop",
  path: "/work/shop",
  request: {
    _tag: "Clone",
    url: "https://github.com/acme/shop.git",
    destination: "/work/shop",
  },
} satisfies Omit<ActionRun, "state">;

const RunActivityView = Html.component({
  name: "RunActivityView",
  props: Schema.Struct({
    run: ActionRun,
    layout: Schema.Literals(["Stacked", "Inline"]),
    align: Schema.Literals(["Start", "Center"]),
  }),
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: () => null,
  view: (h) =>
    RunActivity(h, {
      run: h.props.run,
      layout: h.props.layout,
      align: h.props.align,
    }),
});

function running(progress: string | null): ActionRun {
  return {
    ...base,
    state: { _tag: "Running", startedAt, progress },
  };
}

test("shows the action, its progress line as a tooltip and a native bar for a measurable phase", () => {
  const progress = "Receiving objects:  87% (11694/13441), 44.39 MiB | 21.74 MiB/s";

  const scene = HtmlScene.start(RunActivityView, {
    run: running(progress),
    layout: "Stacked",
    align: "Start",
  });

  assert(scene.query(Locator.text("Cloning", { exact: true })));
  assert(scene.query(Locator.attr("title", progress)));
  assert.equal(scene.query(Locator.text(", 70% done", { exact: true })) !== undefined, true);

  const bar = scene.get(Locator.tag("progress"));
  assert.equal(bar.attrs?.["aria-hidden"], "true");
  assert.equal(bar.attrs?.max, "1");
  assert.close(Number(bar.attrs?.value), 0.696);
});

test("keeps the progress tooltip without a bar when the phase cannot be measured", () => {
  const progress = "Cloning into 'fleetfrog'...";

  const scene = HtmlScene.start(RunActivityView, {
    run: running(progress),
    layout: "Inline",
    align: "Center",
  });

  assert(scene.query(Locator.text("Cloning", { exact: true })));
  assert(scene.query(Locator.attr("title", progress)));
  assert.equal(scene.query(Locator.tag("progress")), undefined);
  assert.equal(scene.query(Locator.text("% done")), undefined);
});

test("a queued run has no progress tooltip or bar", () => {
  const scene = HtmlScene.start(RunActivityView, {
    run: { ...base, state: { _tag: "Queued" } },
    layout: "Inline",
    align: "Start",
  });

  assert(scene.query(Locator.text("Waiting to clone", { exact: true })));
  assert.equal(scene.query(Locator.attr("title")), undefined);
  assert.equal(scene.query(Locator.tag("progress")), undefined);
  assert.equal(scene.query(Locator.text("% done")), undefined);
});
