import { Effect, Ref } from "effect";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { windowSize } from "@fleetfrog/protocol/domain/history";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { openPage } from "../openSessionsPage.ts";
import { lidSession, orderedValves, pumpSession, ran, studio } from "../testSessions.ts";

import type { RowPlace } from "./timelineRows.ts";

const link = (name: RegExp | string) => HtmlLocator.role("link", { name });
const button = (name: string | RegExp) => HtmlLocator.role("button", { name });
const details = HtmlLocator.role("region", { name: "Step contents" });
const orders = button(/^Bash Failed order valves/);
const supplier = button(/^Subagent Compare the suppliers/);
const comparing = button(/Reply Comparing/);
const catalogue = button(/open catalogue/);
const ordered = button(/^Reply Ordered\. \(step \d+\)$/);

const timelineOf = (
  at: number,
  selected: Partial<{ step: RowPlace["step"]; subagent: typeof lidSession }> = {},
) =>
  AppRoute.Session({
    params: { session: pumpSession },
    search: { at, view: "timeline", ...selected },
  });

for (const [name, at] of [
  ["events were added in front of it", 490],
  ["a queued prompt was added between its prompt and the step", 0],
] as const) {
  test(
    `a link to a step made before ${name} selects the same step`,
    testEffect(() =>
      Effect.gen(function* () {
        const { play, follow, address } = yield* openPage(
          timelineOf(at, { step: "tool-491" }),
          (hub) => hub.renumber,
        );

        yield* play.expect(details).toExist();
        yield* play.expect(Locator.text("Failed with exit code 2")).toExist();
        assert.equal(
          address(),
          `/sessions/${pumpSession}?at=500&numbering=1&view=timeline&step=tool-501`,
        );

        yield* follow(link("Open in conversation"));
        assert.equal(address(), `/sessions/${pumpSession}?at=501&numbering=1`);
      }).pipe(Effect.provide(TestHost.layer())),
    ),
  );
}

for (const [view, name] of [
  ["timeline", /Order the spare valves/],
  ["saved", "Saved in this session"],
] as const) {
  test(
    `a link to a prompt in the ${view} view puts the keyboard at that view's heading`,
    testEffect(() =>
      Effect.gen(function* () {
        const { play } = yield* openPage(
          AppRoute.Session({ params: { session: pumpSession }, search: { at: 500, view } }),
        );

        const heading = HtmlLocator.role("heading", { name });
        assert(play.root.query(heading));
        yield* play.expect(heading).toBeFocused();
      }).pipe(Effect.provide(TestHost.layer())),
    ),
  );
}

test(
  "a failed tool call found in the timeline opens at the same place in the conversation",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, follow, address, back } = yield* openPage(
        AppRoute.Session({ params: { session: pumpSession }, search: { at: 500 } }),
      );

      yield* follow(link("Timeline"));
      yield* play
        .expect(HtmlLocator.role("region", { name: "Machine use during this prompt" }))
        .toBeAbsent();
      assert.equal(address(), `/sessions/${pumpSession}?at=500&view=timeline`);
      yield* play.expect(Locator.text("Ordered.")).toExist();

      yield* play.click(orders);
      yield* play.expect(details).toExist();
      yield* play.expect(Locator.text("Failed with exit code 2")).toExist();
      yield* play.expect(Locator.text("from event 502")).toExist();
      assert.equal(address(), `/sessions/${pumpSession}?at=500&view=timeline&step=tool-501`);

      yield* back;
      yield* play.expect(details).toBeAbsent();
      yield* play.click(orders);

      const before = hub.requests.length;
      yield* follow(link("Open in conversation"));
      assert.equal(address(), `/sessions/${pumpSession}?at=501`);
      yield* play.expect(Locator.text("from event 502")).toExist();

      const loaded = hub.requests.slice(before).filter(({ tag }) => tag === "Conversation");
      assert.deepEqual(
        loaded.map(({ payload }) => payload),
        [{ session: pumpSession, from: 500 }],
      );
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "the keyboard moves through the steps, into a subagent, and through their details",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, address, pass } = yield* openPage(timelineOf(500));
      const first = button("Reply (step 1)");
      yield* play.expect(comparing).toBeAbsent();

      yield* play.keydown(first, "ArrowDown");
      yield* play.expect(orders).toBeFocused();
      yield* play.keydown(orders, "ArrowDown");
      yield* play.expect(supplier).toHaveAttribute("aria-expanded", "false");
      yield* play.keydown(supplier, "ArrowRight");
      yield* play.expect(supplier).toHaveAttribute("aria-expanded", "true");
      yield* play.keydown(supplier, "ArrowRight");
      yield* play.expect(comparing).toBeFocused();
      yield* play.expect(details).toBeAbsent();

      yield* play.click(comparing);
      yield* play.expect(details).toExist();
      yield* play.keydown(comparing, "ArrowDown");
      yield* play.expect(catalogue).toBeFocused();
      yield* play.keydown(catalogue, "ArrowDown");
      yield* play.expect(ordered).toBeFocused();
      yield* pass("300 millis");
      assert.equal(address(), `/sessions/${pumpSession}?at=500&view=timeline&step=reply-503`);

      const read = hub.requests.filter(({ tag }) => tag === "Event");
      assert.deepEqual(
        read.map(({ payload }) => payload),
        [
          { session: lidSession, ordinal: 3, offset: 0, size: windowSize },
          { session: pumpSession, ordinal: 503, offset: 0, size: windowSize },
        ],
      );

      yield* play.keydown(ordered, "ArrowUp");
      yield* play.keydown(catalogue, "ArrowLeft");
      yield* play.expect(supplier).toBeFocused();
      yield* play.keydown(supplier, "Escape");
      yield* play.expect(details).toBeAbsent();
      yield* play.expect(supplier).toBeFocused();
      yield* play.expect(comparing).toExist();
      assert.equal(address(), `/sessions/${pumpSession}?at=500&view=timeline`);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a link to a subagent's step shows it, and closing that subagent selects the subagent",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, address } = yield* openPage(
        timelineOf(500, { step: "reply-3", subagent: lidSession }),
      );

      yield* play.expect(comparing).toHaveAttribute("aria-current", "true");
      yield* play.click(button("Steps of subagent Compare the suppliers"));
      yield* play.expect(comparing).toBeAbsent();
      yield* play.expect(supplier).toHaveAttribute("aria-current", "true");
      assert.equal(
        address(),
        `/sessions/${pumpSession}?at=500&view=timeline&step=subagent-1&subagent=${lidSession}`,
      );
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "choosing another prompt shows its timeline and leaves the chosen step behind",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, address, back } = yield* openPage(timelineOf(500, { step: "reply-503" }));
      yield* play.expect(details).toExist();
      yield* play.click(button(/Which pump suits the orchard\? 42/));
      assert.equal(address(), `/sessions/${pumpSession}?at=0&view=timeline`);
      yield* play.expect(details).toBeAbsent();
      yield* play.expect(Locator.text("Prompt 1 of 2")).toExist();

      yield* play
        .expect(HtmlLocator.role("heading", { name: "Which pump suits the orchard?", level: 2 }))
        .toBeFocused();

      yield* back;
      yield* play.expect(details).toExist();

      const asked = hub.requests.filter(({ tag }) => tag === "PromptSteps");
      assert.deepEqual(
        asked.map(({ payload }) => payload),
        [500, 0, 500].map((at) => ({ session: pumpSession, at })),
      );
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "choosing the timeline while the conversation is still finding its place leaves the focus alone",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, follow, address } = yield* openPage(
        AppRoute.Session({ params: { session: pumpSession }, search: { at: 500 } }),
      );

      const prompt = HtmlLocator.role("heading", { name: /^Which pump/, level: 2 });
      yield* hub.hold("Conversation");
      yield* play.click(HtmlLocator.role("button", { name: /Which pump/ }));
      yield* follow(HtmlLocator.role("link", { name: "Timeline" }));
      assert.equal(address(), `/sessions/${pumpSession}?at=0&view=timeline`);
      yield* play.expect(prompt).toExist();
      yield* play.expect(prompt).toBeFocused(false);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a long prompt shows its steps in parts and continues from the first new one",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, go } = yield* openPage(AppRoute.Sessions());
      const [prompt, ...subagents] = orderedValves.runs;

      const steps = Array.from({ length: 450 }, (_, index) =>
        ran(1000 + index, [index, index + 1], `check ${index}.`),
      );

      yield* Ref.set(hub.steps, { ...orderedValves, runs: [{ ...prompt, steps }, ...subagents] });
      yield* go(AppRoute.print(timelineOf(500)));
      yield* play.expect(button(/check 198\./)).toExist();
      yield* play.expect(button(/check 220\./)).toBeAbsent();
      yield* play.click(button(/^Show more/));
      yield* play.expect(button(/check 199\./)).toBeFocused();
      yield* play.expect(button(/check 220\./)).toExist();
      assert.equal(play.root.query(button(/check 449\./)), undefined);

      yield* go(AppRoute.print(timelineOf(0)));
      yield* go(AppRoute.print(timelineOf(500, { step: "tool-1300" })));
      yield* play.click(button("Close details"));
      yield* play.expect(details).toBeAbsent();
      yield* play.expect(button(/check 300\./)).toBeFocused();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "the timeline of a session that is still running follows it",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, told } = yield* openPage(timelineOf(500));
      const [prompt, ...subagents] = orderedValves.runs;
      const steps = [...prompt.steps, ran(504, [100, 101], "track order")];
      yield* Ref.set(hub.steps, { ...orderedValves, runs: [{ ...prompt, steps }, ...subagents] });
      yield* told("sessions");
      yield* play.expect(button(/track order/)).toBeAbsent();
      yield* hub.addSubagentEvent;
      yield* told("sessions");
      yield* play.expect(button(/track order/)).toExist();

      const asked = hub.requests.filter(({ tag }) => tag === "PromptSteps");
      assert.equal(asked.length, 2);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a prompt's cost stops being partial once it's counted, even if another prompt leaves the session's cost incomplete",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, told } = yield* openPage(timelineOf(500));
      const [prompt, ...subagents] = orderedValves.runs;
      const uncounted = { ...prompt, cost: { known: 1.5, complete: false } };
      const partial = Locator.text("At least $1.50 with subagents");
      yield* Ref.set(hub.steps, { ...orderedValves, runs: [uncounted, ...subagents] });
      yield* Ref.set(hub.counted, false);
      yield* hub.addSubagentEvent;
      yield* told("sessions");
      yield* play.expect(partial).toExist();
      yield* Ref.set(hub.steps, orderedValves);
      yield* Ref.set(hub.counted, true);
      yield* told("sessions");
      assert.equal(play.root.query(partial), undefined);
      assert(play.root.query(Locator.text("About $1.50 with subagents")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a prompt shows machine averages and peaks only for available readings",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, go } = yield* openPage(AppRoute.Sessions());
      yield* Ref.set(hub.steps, {
        ...orderedValves,
        machineUsage: {
          machineId: MachineId.make(studio),
          cpu: { average: 0.5, peak: 0.75, readings: 2 },
          memory: { average: 0.25, peak: 0.25, readings: 1 },
          gpu: { average: 0.375, peak: 0.75, readings: 2 },
          samples: [
            { offsetMs: 20000, cpu: 0.25, memory: null, gpu: 0 },
            { offsetMs: 80000, cpu: 0.75, memory: 0.25, gpu: 0.75 },
          ],
        },
      });
      yield* go(AppRoute.print(timelineOf(500)));
      yield* play
        .expect(HtmlLocator.role("region", { name: "Machine use during this prompt" }))
        .toExist();
      yield* play.expect(Locator.text("50% average")).toExist();
      yield* play.expect(Locator.text("Machine GPU")).toExist();
      yield* play.expect(Locator.text("75% peak")).toHaveCount(2);
      yield* play.expect(Locator.text("1 reading")).toExist();
      assert.equal(play.root.query(Locator.text("25% peak")), undefined);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
