import { DateTime, Effect, Layer, Option, Stream, SubscriptionRef } from "effect";
import { TestClock } from "effect/testing";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute, routing } from "#/app/routes.ts";
import { LiveFleet } from "#/rpc/Hub.ts";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { fleet, live } from "../fleet/testFleet.ts";
import { AlertsView } from "./AlertsPage.ts";
import { LiveAlertsTurnedOff, SwitchAlert } from "./alertsTurnedOff.ts";
import { DismissAlert } from "./dismissAlert.ts";
import { FocusEndedAlert } from "./focusEndedAlert.ts";
import { FocusOlderAlert } from "./focusOlderAlert.ts";
import { LiveAlerts } from "./liveAlerts.ts";
import { LivePastAlerts } from "./pastAlerts.ts";
import { revealAlert } from "./revealAlert.ts";
import { pastTestAlert, testAlert } from "./testAlerts.ts";

import type { SaveState } from "#/ui/SaveState.ts";
import type {
  ActiveAlert,
  AlertDismissal,
  AlertSwitch,
  AlertTurnedOff,
  PastAlert,
  PastAlertsQuery,
} from "@fleetfrog/protocol/domain/alert";

const section = (name: string) => HtmlLocator.role("region", { name });
const link = (name: string) => HtmlLocator.role("link", { name });

const openAlerts = Effect.fnUntraced(function* ({
  path = "/alerts",
  active = [],
  past = [],
  hasMore = false,
  off = [],
  answer = { _tag: "Saved" },
  answered = Infinity,
}: {
  readonly path?: string;
  readonly active?: ReadonlyArray<ActiveAlert>;
  readonly past?: ReadonlyArray<PastAlert>;
  readonly hasMore?: boolean;
  readonly off?: ReadonlyArray<AlertTurnedOff>;
  readonly answer?: SaveState;
  readonly answered?: number;
}) {
  yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-09-01T07:00:00Z")));
  const reported = yield* SubscriptionRef.make(active);
  const history = yield* SubscriptionRef.make(past);
  const queries: Array<PastAlertsQuery> = [];
  const dismissals: Array<AlertDismissal> = [];
  const focused: Array<string> = [];
  const switches: Array<AlertSwitch> = [];
  const turnedOff = yield* SubscriptionRef.make(off);

  const route = Option.getOrThrow(AppRoute.parse(path));
  assert(route._tag === "Alerts");

  const context = yield* Layer.build(
    Layer.mergeAll(
      LiveFleet.toLayer(() => Stream.make(live(fleet)).pipe(Stream.concat(Stream.never))),
      LiveAlerts.toLayer(() => SubscriptionRef.changes(reported)),
      LivePastAlerts.toLayer((query) => {
        queries.push(query);

        if (queries.length > answered) {
          return Stream.never;
        }

        return SubscriptionRef.changes(history).pipe(
          Stream.map((alerts) => ({ _tag: "Ready", value: { alerts, hasMore } }) as const),
        );
      }),
      DismissAlert.toLayer((dismissal) =>
        Effect.sync(() => {
          dismissals.push(dismissal);

          return answer;
        }),
      ),
      FocusEndedAlert.toLayer(({ id }) => Effect.sync(() => void focused.push(id))),
      LiveAlertsTurnedOff.toLayer(() =>
        SubscriptionRef.changes(turnedOff).pipe(
          Stream.map((value) => ({ _tag: "Ready", value }) as const),
        ),
      ),
      SwitchAlert.toLayer((change) => Effect.sync(() => void switches.push(change))),
      FocusOlderAlert.toLayer(({ after }) => Effect.sync(() => void focused.push(after))),
      Router.memory({ ...routing, history: Router.memoryHistory(path) }),
    ),
  );

  const play = yield* HtmlPlay.make(AlertsView, { route }).pipe(Effect.provide(context));
  yield* TestHost.settle;

  return { play, reported, history, queries, dismissals, focused, switches, turnedOff };
});

const kept = testAlert(1, { title: "Disk nearly full on barn", fixPath: "/fleet/barn" });

const ended = pastTestAlert(2, {
  title: "GitHub isn't working",
  condition: "integration-not-working",
  fixPath: "/settings/github",
});

test(
  "active and past alerts each lead to the place to fix them, unless what they were about is gone",
  testEffect(() =>
    Effect.gen(function* () {
      const gone = pastTestAlert(3, { title: "press is offline", endedBecause: "removed" });
      const { play } = yield* openAlerts({ active: [kept], past: [ended, gone] });

      assert.equal(play.root.get(link("Disk nearly full on barn")).attrs?.href, "/fleet/barn");
      assert.equal(play.root.get(link("GitHub isn't working")).attrs?.href, "/settings/github");
      assert.equal(play.root.query(link("press is offline")), undefined);
      yield* play.expect(section("Active")).toHaveText(/Disk nearly full on barn/u);
      yield* play.expect(section("Past")).toHaveText(/working.*press is offline.*Removed/u);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an alert that is fixed outside the dashboard opens its guide in a new tab",
  testEffect(() =>
    Effect.gen(function* () {
      const guide = "https://github.com/jameswyse/fleetfrog/blob/HEAD/docs/backups.md";

      const outside = testAlert(5, {
        title: "The database's indexes are out of date",
        fixPath: guide,
      });

      const { play } = yield* openAlerts({ active: [kept, outside] });

      assert.match(
        play.root.get(link("The database's indexes are out of date (opens in a new tab)")).attrs,
        { href: guide, target: "_blank", rel: "noreferrer" },
      );
      assert.equal(play.root.get(link("Disk nearly full on barn")).attrs?.target, undefined);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "every active alert is listed with its own time, labelled for screen readers",
  testEffect(() =>
    Effect.gen(function* () {
      const second = testAlert(4, { title: "Atlas is offline", level: "warning" });
      const { play } = yield* openAlerts({ active: [kept, second], past: [ended] });

      assert.equal(play.root.all(HtmlLocator.role("listitem")).length, 3);
      yield* play.expect(section("Active")).toHaveText(/barn.*Started .*Atlas.*Started /u);
      yield* play.expect(section("Past")).toHaveText(/Started .*Ended .*Lasted /u);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a link to an alert marks its row, and asks for it even when it ended long ago",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, queries } = yield* openAlerts({
        path: `/alerts?alert=${ended.id}`,
        active: [kept],
        past: [ended],
      });

      const marked = play.root
        .all(HtmlLocator.role("listitem"))
        .filter(({ attrs }) => attrs?.["aria-current"] === "true");

      assert.equal(marked.length, 1);
      assert.equal(play.root.all(section("Past")).length, 1);
      assert.equal(queries[0]?.including, ended.id);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a chosen alert is revealed once, and stays marked without taking the focus when it ends",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, reported, history } = yield* openAlerts({
        path: `/alerts?alert=${kept.id}`,
        active: [kept],
      });

      yield* play.mounted(revealAlert);

      yield* SubscriptionRef.set(reported, []);
      yield* SubscriptionRef.set(history, [pastTestAlert(1, { title: kept.title })]);
      yield* TestHost.settle;

      const row = play.root.get(HtmlLocator.role("listitem"));
      assert.equal(row.attrs?.["aria-current"], "true");
      assert.equal((yield* Effect.exit(play.expectMount(revealAlert())))._tag, "Failure");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an alert is dismissed from its menu, stays under Active, and can be restored",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, reported, dismissals } = yield* openAlerts({ active: [kept] });
      const menu = HtmlLocator.role("button", { name: "Actions for Disk nearly full on barn" });

      yield* play.click(menu);
      yield* play.click(HtmlLocator.role("button", { name: "Dismiss" }));
      yield* TestHost.settle;
      assert.deepEqual(dismissals, [{ id: kept.id, dismissed: true }]);

      yield* SubscriptionRef.set(reported, [{ ...kept, dismissed: true }]);
      yield* TestHost.settle;
      yield* play.expect(section("Active")).toHaveText(/barn.*Dismissed/u);

      yield* play.click(menu);
      yield* play.click(HtmlLocator.role("button", { name: "Restore" }));
      yield* TestHost.settle;
      assert.deepEqual(dismissals[1], { id: kept.id, dismissed: false });
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an active alert is turned off for its disk or everywhere, and focus follows it to Past",
  testEffect(() =>
    Effect.gen(function* () {
      const condition = "disk-nearly-full";
      const { subject } = kept;
      const machineId = MachineId.make("aaaaaaaa-0000-4000-8000-000000000001");

      const { play, reported, history, focused, switches } = yield* openAlerts({
        active: [{ ...kept, machineId }],
      });

      const menu = HtmlLocator.role("button", { name: "Actions for Disk nearly full on barn" });
      yield* play.click(menu);
      yield* play.expect(HtmlLocator.role("button", { name: "Turn off everywhere" })).toExist();
      yield* play.click(HtmlLocator.role("button", { name: "Turn off for this disk" }));
      yield* TestHost.settle;
      assert.deepEqual(switches, [{ condition, subject, on: false }]);

      yield* SubscriptionRef.set(reported, []);
      yield* SubscriptionRef.set(history, [
        pastTestAlert(1, { title: kept.title, endedBecause: "turnedOff" }),
      ]);
      yield* TestHost.settle;
      yield* play.expect(section("Past")).toHaveText(/barn.*Turned off/u);
      assert.deepEqual(focused, [kept.id]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a past alert's menu turns it on again, and offers only everywhere once its machine is gone",
  testEffect(() =>
    Effect.gen(function* () {
      const condition = "integration-not-working";
      const { subject } = ended;
      const row = { title: null, machineId: null };
      const gone = pastTestAlert(3, { title: "press is offline", condition: "server-offline" });

      const { play, switches, turnedOff } = yield* openAlerts({
        past: [ended, gone],
        off: [{ ...row, condition, subject }],
      });

      const open = (title: string) =>
        play.click(HtmlLocator.role("button", { name: `Actions for ${title}` }));

      const item = (name: string) => HtmlLocator.role("button", { name });

      yield* open("GitHub isn't working");
      yield* play.expect(item("Turn off everywhere")).toExist();
      yield* play.click(item("Turn on for this integration"));
      yield* TestHost.settle;
      assert.deepEqual(switches, [{ condition, subject, on: true }]);

      yield* SubscriptionRef.set(turnedOff, [{ ...row, condition }]);
      yield* TestHost.settle;
      yield* open("GitHub isn't working");
      yield* play.expect(item("Turn on everywhere")).toExist();
      yield* play.expect(item("Turn on for this integration")).toBeAbsent();
      yield* open("GitHub isn't working");

      yield* open("press is offline");
      yield* play.expect(item("Turn off everywhere")).toExist();
      yield* play.expect(item("Turn off for this server")).toBeAbsent();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "filters narrow both lists, and older alerts come a page at a time",
  testEffect(() =>
    Effect.gen(function* () {
      const conditions = encodeURIComponent('["integration-not-working"]');

      const { play, queries } = yield* openAlerts({
        path: `/alerts?conditions=${conditions}`,
        active: [kept],
        past: [ended],
        hasMore: true,
      });

      yield* play.expect(section("Active")).toBeAbsent();
      assert.deepEqual(queries[0]?.conditions, ["integration-not-working"]);
      assert.equal(queries[0]?.limit, 50);

      yield* play.click(HtmlLocator.role("button", { name: "Show older" }));
      yield* TestHost.settle;
      assert.equal(queries.at(-1)?.limit, 100);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a new filter hides the past alerts it leaves out before the hub answers",
  testEffect(() =>
    Effect.gen(function* () {
      const disk = pastTestAlert(3);

      const { play, queries } = yield* openAlerts({
        past: [ended, disk],
        hasMore: true,
        answered: 1,
      });

      const filter = Effect.fnUntraced(function* (condition: string) {
        const conditions = encodeURIComponent(JSON.stringify([condition]));
        const route = Option.getOrThrow(AppRoute.parse(`/alerts?conditions=${conditions}`));
        assert(route._tag === "Alerts");
        play.root.setProps({ route });
        yield* TestHost.settle;
      });

      const older = () => play.root.get(HtmlLocator.role("button", { name: "Show older" })).attrs;
      assert.equal(older()?.["aria-disabled"], undefined);

      yield* filter("disk-nearly-full");
      assert.equal(older()?.["aria-disabled"], "true");
      assert.equal(queries.length, 2);
      yield* play.expect(section("Past")).toHaveText(/Disk nearly full on studio/u);
      assert.equal(play.root.query(link("GitHub isn't working")), undefined);

      yield* filter("backup-failed");
      yield* play.expect(section("Past")).toBeAbsent();
      yield* play.expect(Locator.text("No alerts match.")).toBeAbsent();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "older alerts follow on from the rows already shown, and the first of them takes the focus",
  testEffect(() =>
    Effect.gen(function* () {
      const past = Array.from({ length: 70 }, (_, index) => pastTestAlert(index + 1));
      const [oldest] = past.slice(-1);
      assert(oldest);

      const { play, queries, focused } = yield* openAlerts({
        path: `/alerts?alert=${oldest.id}`,
        past,
        hasMore: true,
      });

      yield* play.click(HtmlLocator.role("button", { name: "Show older" }));
      yield* TestHost.settle;
      assert.equal(queries.at(-1)?.limit, 120);
      assert.deepEqual(focused, [oldest.id]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "with no alerts at all, the page says nothing needs attention",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openAlerts({});
      yield* play.expect(Locator.text("Nothing needs attention.")).toExist();
      yield* play.expect(section("Active")).toBeAbsent();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
