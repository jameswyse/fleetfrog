import { DateTime, Effect, Layer, Option, Stream, SubscriptionRef } from "effect";
import { TestClock } from "effect/testing";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute, routing } from "#/app/routes.ts";
import { LiveFleet } from "#/rpc/Hub.ts";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { fleet, live } from "../fleet/testFleet.ts";
import { AlertsView } from "./AlertsPage.ts";
import { DismissAlert } from "./dismissAlert.ts";
import { LiveAlerts } from "./liveAlerts.ts";
import { LivePastAlerts } from "./pastAlerts.ts";
import { pastTestAlert, testAlert } from "./testAlerts.ts";

import type { SaveState } from "#/ui/SaveState.ts";
import type {
  ActiveAlert,
  AlertDismissal,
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
  answer = { _tag: "Saved" },
}: {
  readonly path?: string;
  readonly active?: ReadonlyArray<ActiveAlert>;
  readonly past?: ReadonlyArray<PastAlert>;
  readonly hasMore?: boolean;
  readonly answer?: SaveState;
}) {
  yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-09-01T07:00:00Z")));
  const reported = yield* SubscriptionRef.make(active);
  const queries: Array<PastAlertsQuery> = [];
  const dismissals: Array<AlertDismissal> = [];

  const route = Option.getOrThrow(AppRoute.parse(path));
  assert(route._tag === "Alerts");

  const context = yield* Layer.build(
    Layer.mergeAll(
      LiveFleet.toLayer(() => Stream.make(live(fleet)).pipe(Stream.concat(Stream.never))),
      LiveAlerts.toLayer(() => SubscriptionRef.changes(reported)),
      LivePastAlerts.toLayer((query) => {
        queries.push(query);

        return Stream.make({ _tag: "Ready", value: { alerts: past, hasMore } } as const).pipe(
          Stream.concat(Stream.never),
        );
      }),
      DismissAlert.toLayer((dismissal) =>
        Effect.sync(() => {
          dismissals.push(dismissal);

          return answer;
        }),
      ),
      Router.memory({ ...routing, history: Router.memoryHistory(path) }),
    ),
  );

  const play = yield* HtmlPlay.make(AlertsView, { route }).pipe(Effect.provide(context));
  yield* TestHost.settle;

  return { play, reported, queries, dismissals };
});

const kept = testAlert(1, { title: "Disk nearly full on barn", fixPath: "/fleet/barn" });
const ended = pastTestAlert(2, { title: "GitHub isn't working", fixPath: "/settings/github" });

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
      yield* play.expect(section("Past")).toHaveText(/3 hrs.*press is offline.*Removed/u);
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
  "with no alerts at all, the page says nothing needs attention",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openAlerts({});
      yield* play.expect(Locator.text("Nothing needs attention.")).toExist();
      yield* play.expect(section("Active")).toBeAbsent();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
