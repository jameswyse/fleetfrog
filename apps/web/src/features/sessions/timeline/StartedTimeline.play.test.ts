import { Effect } from "effect";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { openPage } from "../openSessionsPage.ts";
import {
  lidSession,
  pumpSession,
  stockSession,
  studioPicture,
  valveSession,
} from "../testSessions.ts";

const link = (name: RegExp | string) => HtmlLocator.role("link", { name });
const button = (name: string | RegExp) => HtmlLocator.role("button", { name });
const heading = (name: string) => HtmlLocator.role("heading", { name, level: 2 });
const row = (name: RegExp) => HtmlLocator.role("row", { name });

const sessionsOf = (session: typeof pumpSession) =>
  AppRoute.Session({ params: { session }, search: { view: "sessions" } });

test(
  "the sessions a session started open their own timelines, and show the ones they started beneath them",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, follow, address } = yield* openPage(
        AppRoute.Session({ params: { session: pumpSession }, search: { at: 500 } }),
      );

      const before = hub.requests.length;
      yield* follow(link("1 session started"));
      assert.equal(address(), `/sessions/${pumpSession}?at=500&view=sessions`);
      yield* play.expect(row(/^This session Codex on Studio/)).toExist();
      yield* play
        .expect(row(/ Compare the valves .*Codex\s+Also used Claude Code on Studio/))
        .toExist();

      for (const name of [/^This session/, / Compare the valves/]) {
        assert(play.root.query(studioPicture.pipe(Locator.inside(row(name)))));
      }

      const asked = hub.requests.slice(before).map(({ tag }) => tag);
      assert(!asked.includes("Conversation"));

      assert.equal(
        play.root.get(link("Compare the valves")).attrs?.href,
        `/sessions/${valveSession}?view=timeline`,
      );

      const stock = row(/^Level 2: Check the stock .*Claude Code subagent on Studio/);
      const nested = button("1 session started by Compare the valves");
      yield* play.expect(stock).toBeAbsent();
      yield* play.click(nested);
      yield* play.expect(stock).toExist();
      yield* play.click(nested);
      yield* play.expect(stock).toBeAbsent();

      yield* play.click(button("Show nested sessions"));
      yield* play.expect(stock).toExist();
      yield* play.click(button("Hide nested sessions"));
      yield* play.expect(stock).toBeAbsent();
      assert.equal(address(), `/sessions/${pumpSession}?at=500&view=sessions`);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "choosing a prompt beside the started sessions opens its timeline there",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, follow, address } = yield* openPage(
        AppRoute.Session({ params: { session: pumpSession }, search: { at: 500 } }),
      );

      const prompt = HtmlLocator.role("heading", { name: "Order the spare valves", level: 2 });
      yield* follow(link("1 session started"));
      yield* play.click(button(/Order the spare valves/));
      assert.equal(address(), `/sessions/${pumpSession}?at=500&view=timeline`);
      yield* play.expect(prompt).toBeFocused();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "Timeline opens on the whole session when it started others, and on the chosen prompt otherwise",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, go, follow, address } = yield* openPage(
        AppRoute.Session({ params: { session: pumpSession }, search: {} }),
      );

      yield* follow(link("Timeline"));
      assert.equal(address(), `/sessions/${pumpSession}?view=sessions`);
      yield* play.expect(row(/ Compare the valves /)).toExist();

      yield* go(`/sessions/${pumpSession}?at=500`);
      yield* follow(link("Timeline"));
      assert.equal(address(), `/sessions/${pumpSession}?at=500&view=timeline`);
      yield* follow(link(/^Whole session/));
      yield* play.expect(row(/ Compare the valves /)).toExist();

      yield* go(`/sessions/${stockSession}`);
      yield* follow(link("Timeline"));
      assert.equal(address(), `/sessions/${stockSession}?view=timeline`);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a session that started nothing shows its own timeline, even from a link to the whole session",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, go, follow } = yield* openPage(
        AppRoute.Session({ params: { session: stockSession }, search: {} }),
      );

      yield* play.expect(link("Timeline")).toExist();
      assert.equal(play.root.query(link(/started$/)), undefined);
      yield* go(AppRoute.print(sessionsOf(stockSession)));
      assert(play.root.query(heading("Order the spare valves")));
      assert.equal(play.root.query(link(/^Whole session/)), undefined);

      yield* go(AppRoute.print(sessionsOf(pumpSession)));
      yield* follow(link("Next session: Print a lid"));
      assert(play.root.query(heading("Order the spare valves")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a long list of started sessions continues from the first new one",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openPage(sessionsOf(lidSession), (hub) => hub.addLidHelpers(230));
      yield* play.expect(link("Lid helper 200")).toExist();
      yield* play.expect(link("Lid helper 201")).toBeAbsent();
      yield* play.click(button("Show more, 30 sessions left"));
      yield* play.expect(link("Lid helper 201")).toBeFocused();
      yield* play.expect(link("Lid helper 230")).toExist();
      assert.equal(play.root.query(button(/^Show more/)), undefined);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "opening the last session on a page shows the sessions it started",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openPage(sessionsOf(lidSession), (hub) =>
        Effect.andThen(hub.addLidHelpers(202), hub.nestLidHelpersAfter(200)),
      );

      yield* play.click(button("2 sessions started by Lid helper 200"));
      yield* play.expect(link("Lid helper 202")).toExist();
      assert.equal(play.root.query(button(/^Show more/)), undefined);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "started sessions that can't be read offer another try, and a new one appears by itself",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, go, told } = yield* openPage(AppRoute.Sessions());
      yield* hub.addLidHelpers(1);
      yield* hub.interruptOnly("StartedTotals");
      yield* go(AppRoute.print(sessionsOf(lidSession)));
      yield* play.expect(HtmlLocator.role("alert")).toExist();
      yield* hub.recover;
      yield* play.click(button("Try again"));
      yield* TestHost.settle;
      yield* play.expect(link("Lid helper 1")).toExist();
      yield* hub.addLidHelpers(2);
      yield* told("sessions");
      assert(play.root.query(link("Lid helper 2")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
