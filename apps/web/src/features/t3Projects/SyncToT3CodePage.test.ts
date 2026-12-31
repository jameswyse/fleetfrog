import { Effect, Exit, Layer, Queue, SubscriptionRef } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { controlledHub, fleet, live, machine, offline, takeRequest } from "../fleet/testFleet.ts";
import { SyncToT3CodePage } from "./SyncToT3CodePage.ts";

import type {
  PlannedT3Project,
  T3MachineResult,
  T3ProjectsPlan,
} from "@fleetfrog/protocol/dashboard/t3ProjectUpdate";
import type { Machine } from "@fleetfrog/protocol/domain/fleet";

const birch: Machine = { ...machine, customName: "Birch", allowsT3Projects: true };
const willow: Machine = { ...offline, customName: "Willow", allowsT3Projects: true };

const inherited = { scripts: [], defaultModel: false, newThreads: false, others: 0 };

const leftover = {
  _tag: "Archive",
  chosen: true,
  unfinished: false,
  ownSettings: inherited,
} as const;

const orchard: PlannedT3Project = {
  projectId: "aaaaaaaa-0000-4000-8000-0000000000a1",
  name: "Orchard",
  icon: "leaf",
  color: "green",
  machines: [
    {
      machineId: birch.id,
      changes: [
        {
          _tag: "Update",
          key: "combine",
          chosen: true,
          renamedFrom: "orchard-api",
          icon: true,
          folders: [
            { path: "/code/orchard-web", repository: "orchard-web" },
            { path: "/notes/orchard", repository: null },
          ],
          restores: false,
          holdsOtherRepositories: false,
        },
        { ...leftover, key: "web", title: "orchard-web", folders: ["/code/orchard-web"] },
        {
          ...leftover,
          key: "docs",
          title: "orchard-docs",
          folders: ["/code/orchard-docs"],
          chosen: false,
          ownSettings: { ...inherited, scripts: ["Preview"] },
        },
        {
          ...leftover,
          key: "ios",
          title: "orchard-ios",
          folders: ["/code/orchard-ios"],
          chosen: false,
          unfinished: true,
        },
      ],
    },
  ],
};

const woodwork: PlannedT3Project = {
  projectId: "aaaaaaaa-0000-4000-8000-0000000000a2",
  name: "Woodwork",
  icon: null,
  color: null,
  machines: [
    {
      machineId: birch.id,
      changes: [
        {
          _tag: "Add",
          key: "add",
          chosen: true,
          folders: [{ path: "/code/woodwork", repository: "woodwork" }],
          beside: null,
        },
      ],
    },
  ],
};

const plan: T3ProjectsPlan = {
  projects: [orchard, woodwork],
  machines: [
    { machineId: birch.id, label: "Birch", problem: null },
    { machineId: willow.id, label: "Willow", problem: "Offline" },
  ],
};

const button = (name: string | RegExp) => HtmlLocator.role("button", { name });
const checkbox = (name: string | RegExp) => HtmlLocator.role("checkbox", { name });
const update = button("Sync to T3 Code");

const openPage = Effect.fnUntraced(function* (machines: readonly Machine[] = [birch, willow]) {
  const { hub, sent, state, write } = yield* controlledHub;

  const show = (shown: readonly Machine[]) =>
    SubscriptionRef.set(state, live({ ...fleet, machines: shown }));

  yield* show(machines);

  const play = yield* HtmlPlay.make(SyncToT3CodePage, {}).pipe(
    Effect.provide(yield* Layer.build(hub)),
  );

  const answerPlan = Effect.fnUntraced(function* (exit: T3ProjectsPlan | "Broken") {
    const { id } = yield* takeRequest(sent, "PlanT3Projects");

    yield* write({
      _tag: "Exit",
      clientId: 0,
      requestId: id,
      exit: exit === "Broken" ? Exit.die("Refused") : Exit.succeed(exit),
    });
    yield* TestHost.settle;
  });

  const submit = Effect.gen(function* () {
    yield* play.click(update);
    const request = yield* takeRequest(sent, "UpdateT3Projects");

    const report = (result: T3MachineResult["result"]) =>
      write({
        _tag: "Chunk",
        clientId: 0,
        requestId: request.id,
        values: [{ machineId: birch.id, result }],
      }).pipe(Effect.andThen(TestHost.settle));

    const end = Effect.suspend(() =>
      write({
        _tag: "Exit",
        clientId: 0,
        requestId: request.id,
        exit: Exit.succeed(undefined),
      }),
    ).pipe(Effect.andThen(TestHost.settle));

    return { payload: request.payload, report, end };
  });

  return { play, sent, show, answerPlan, submit };
});

test(
  "only ticked changes are sent, and the page then says what was and wasn't made",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, answerPlan, submit } = yield* openPage();
      yield* answerPlan(plan);
      yield* play.expect(Locator.text("3 changes on 1 machine")).toExist();
      yield* play.click(button(/^Orchard/));
      yield* play.expect(Locator.text(" · Not a repo")).toExist();
      yield* play.expect(Locator.text("It has its own script “Preview”.")).toExist();
      yield* play.click(checkbox(/^Archive “orchard-docs”/));
      yield* play.click(checkbox("Sync Woodwork"));

      const { payload, report, end } = yield* submit;
      assert.deepEqual(payload, {
        changes: [{ machineId: birch.id, keys: ["combine", "web", "docs"] }],
      });
      yield* play.expect(Locator.text("Syncing…")).toExist();
      yield* report({
        _tag: "Updated",
        notMade: [{ key: "web", reason: { _tag: "Unfinished" } }],
        stopped: null,
      });
      yield* end;
      yield* play.expect(Locator.text("2 of 3 changes confirmed")).toExist();
      yield* play.expect(Locator.text("orchard-web")).toExist();
      yield* play.expect(Locator.text("It has an unfinished thread.")).toExist();

      yield* play.click(button("Check again"));
      yield* answerPlan({ ...plan, projects: [], machines: plan.machines.slice(0, 1) });
      yield* play.expect(Locator.text("T3 Code matches FleetFrog.")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "old projects stay unless their combined project is updated, and an unfinished one has no tick",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, answerPlan, submit } = yield* openPage();
      yield* answerPlan(plan);
      yield* play.click(button(/^Orchard/));
      yield* play.expect(Locator.text("Keep “orchard-ios”")).toExist();
      yield* play.expect(checkbox(/orchard-ios/)).toBeAbsent();
      yield* play.click(checkbox(/^Rename from “orchard-api”/));
      yield* play.expect(checkbox(/^Archive “orchard-web”/)).toHaveAttribute("disabled", "");

      const { payload } = yield* submit;
      assert.deepEqual(payload, { changes: [{ machineId: birch.id, keys: ["add"] }] });
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "ticking a project ticks everything in it, then clears it, and nothing can be sent once all are clear",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, sent, answerPlan } = yield* openPage();
      yield* answerPlan(plan);
      const row = play.expect(button(/^Orchard/));
      yield* row.toHaveText(/Update on Birch · Archive 1 old project · 1 old project must wait/u);
      yield* play.click(checkbox("Sync Orchard"));
      yield* row.toHaveText(/Update on Birch · Archive 2 old projects · 1 old project must wait/u);
      yield* play.expect(Locator.text("4 changes on 1 machine")).toExist();
      yield* play.click(checkbox("Sync Orchard"));
      yield* row.toHaveText(
        /Not selected: Update on Birch · Archive 2 old projects · 1 old project must wait/u,
      );
      yield* play.click(checkbox("Sync Woodwork"));
      yield* play.expect(Locator.text("Nothing selected")).toExist();
      yield* play.expect(update).toHaveAttribute("disabled", "");
      assert.equal((yield* Queue.clear(sent)).length, 0);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a machine that connects or is allowed while the page is open is checked, and one that leaves isn't",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, sent, show, answerPlan } = yield* openPage();
      yield* answerPlan(plan);
      yield* play.expect(Locator.text("Offline.")).toExist();
      yield* show([willow]);
      yield* TestHost.settle;
      yield* show([birch, { ...willow, connection: birch.connection, allowsT3Projects: false }]);
      yield* TestHost.settle;
      yield* play.expect(checkbox("Sync Orchard")).toExist();
      yield* show([willow]);
      yield* TestHost.settle;
      yield* show([birch, willow]);
      yield* TestHost.settle;
      yield* play.expect(checkbox("Sync Orchard")).toExist();
      yield* takeRequest(sent, "PlanT3Projects");
      assert.equal((yield* Queue.clear(sent)).length, 1);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a plan that changed, and a hub that stops answering, both say to check again",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, answerPlan, submit } = yield* openPage();
      yield* answerPlan(plan);
      const first = yield* submit;
      yield* first.report({ _tag: "PlanChanged" });
      yield* first.end;
      yield* play
        .expect(Locator.text("Nothing changed. Its projects are different now, so check again."))
        .toExist();
      yield* play.click(button("Check again"));
      yield* answerPlan(plan);
      const second = yield* submit;
      assert.deepEqual(second.payload, first.payload);
      yield* second.end;
      yield* play
        .expect(Locator.text("The hub stopped answering. Check again to see what changed."))
        .toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a failed check can be tried again",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, answerPlan } = yield* openPage();
      yield* answerPlan("Broken");
      yield* play.expect(HtmlLocator.role("alert")).toExist();
      yield* play.click(button("Try again"));
      yield* answerPlan(plan);
      assert(play.root.query(update));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a machine without the permission says how to turn it on",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, answerPlan } = yield* openPage([{ ...birch, allowsT3Projects: false }]);
      yield* answerPlan({
        projects: [],
        machines: [{ machineId: birch.id, label: "Birch", problem: "NotAllowed" }],
      });
      yield* play.expect(Locator.text("fleetfrog agent allow t3-projects")).toExist();
      assert.equal(play.root.query(update), undefined);
      yield* play
        .expect(Locator.text("FleetFrog couldn't check T3 Code on any machine."))
        .toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
