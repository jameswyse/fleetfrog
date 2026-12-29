import { Effect, Layer } from "effect";
import { HtmlLocator, TestMediaQueries } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { phoneWidth } from "../../overview/phoneDetails.ts";
import { openPage } from "../openSessionsPage.ts";
import { pumpSession, valveSession } from "../testSessions.ts";

const link = (name: RegExp | string) => HtmlLocator.role("link", { name });
const button = (name: string | RegExp) => HtmlLocator.role("button", { name });

const sidebar = HtmlLocator.role("navigation", { name: "Prompts" });
const promptSteps = HtmlLocator.role("group", { name: "Your prompts" });
const nextIn = (place: Locator.Locator) => Locator.inside(place, button("Your next prompt"));

const pumpAt = (at?: number) =>
  AppRoute.Session({ params: { session: pumpSession }, search: at === undefined ? {} : { at } });

test(
  "a person can step between their own prompts without losing their place on the button",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, address } = yield* openPage(pumpAt(), (hub) => hub.addAgentMessages(100, 200));
      const next = nextIn(sidebar);
      yield* play.click(next);
      assert.equal(address(), `/sessions/${pumpSession}?at=500`);
      yield* play.expect(next).toBeFocused();
      yield* play.expect(Locator.text("Prompt 4: Order the spare valves")).toExist();
      assert.equal(play.root.get(next).attrs?.["aria-disabled"], "true");

      yield* play.click(Locator.inside(sidebar, button("Your previous prompt")));
      assert.equal(address(), `/sessions/${pumpSession}?at=0`);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "the row that stays in view steps between prompts until a search takes its place",
  testEffect(() =>
    Effect.gen(function* () {
      yield* TestMediaQueries.set(phoneWidth, true);
      const { play, address } = yield* openPage(pumpAt(), (hub) => hub.addAgentMessages(100, 200));
      const next = nextIn(promptSteps);
      yield* play.click(next);
      assert.equal(address(), `/sessions/${pumpSession}?at=500`);
      yield* play.expect(next).toBeFocused();

      yield* play.click(button("Search this session"));
      yield* play.type(HtmlLocator.role("searchbox", { name: "Search this session" }), "p");
      yield* play.expect(next).toBeAbsent();
    }).pipe(Effect.provide(Layer.merge(TestHost.layer(), TestMediaQueries.layer))),
  ),
);

test(
  "a conversation whose recording opens before its first prompt still opens on that prompt",
  testEffect(() =>
    Effect.gen(function* () {
      const opened = AppRoute.Session({ params: { session: valveSession }, search: {} });
      const { play, go } = yield* openPage(opened, (hub) => hub.addAgentMessages(600));
      const first = button(/Order the spare valves/);
      assert.equal(play.root.get(first).attrs?.["aria-current"], "true");
      assert.equal(play.root.get(nextIn(sidebar)).attrs?.["aria-disabled"], "true");

      yield* go(`/sessions/${valveSession}?at=0`);
      assert.equal(play.root.get(first).attrs?.["aria-current"], undefined);
      assert.equal(play.root.get(nextIn(sidebar)).attrs?.["aria-disabled"], undefined);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "messages from agents are folded, and a link to one opens the fold that holds it",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, go } = yield* openPage(pumpAt(), (hub) => hub.addAgentMessages(100, 200));
      const message = button(/Agent message 200/);
      yield* play.expect(message).toBeAbsent();
      yield* play.click(button(/^2 from agents/));
      yield* play.expect(message).toExist();
      yield* play.click(button(/^2 from agents/));
      yield* play.expect(message).toBeAbsent();

      yield* go(`/sessions/${pumpSession}?at=200`);
      assert.equal(play.root.get(message).attrs?.["aria-current"], "true");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a session with only the person's prompts has no folds or steps",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openPage(pumpAt());
      assert(play.root.query(button(/Order the spare valves/)));
      assert.equal(play.root.query(button(/from agents/)), undefined);
      assert.equal(play.root.query(button("Your next prompt")), undefined);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a started session is listed beneath its prompt, and leads back to it",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, follow, address } = yield* openPage(pumpAt());
      yield* play.expect(link(/^Compare the valves/)).toBeAbsent();
      yield* play.click(button(/^1 session started by prompt 2$/));
      yield* follow(link(/^Compare the valves/));
      assert.equal(address(), `/sessions/${valveSession}`);

      yield* follow(link(/^Started by /));
      assert.equal(address(), `/sessions/${pumpSession}?at=500`);
      assert.equal(play.root.get(button(/Order the spare valves/)).attrs?.["aria-current"], "true");
      yield* play.expect(Locator.text("Started 1 session")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
