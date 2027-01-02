import { Effect } from "effect";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { StorageUnavailable } from "@fleetfrog/protocol/domain/storageUnavailable";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { draftOf, openSkills, setOf, skillItem, versionOf } from "./testSkills.ts";

const button = (name: string) => HtmlLocator.role("button", { name });
const link = (name: string | RegExp) => HtmlLocator.role("link", { name });
const alert = HtmlLocator.role("alert");
const tabs = HtmlLocator.role("navigation", { name: "Skills views" });
const has = (text: string) => Locator.text(text);

const set = setOf([versionOf(1, [skillItem("mulch")])], [draftOf("graft", skillItem("graft"))]);

test(
  "each page waits for the set instead of showing an empty one",
  testEffect(() =>
    Effect.gen(function* () {
      for (const [route, loaded] of [
        [AppRoute.Skills(), has("How to mulch.")],
        [AppRoute.SkillsReview(), button("Publish v2")],
        [AppRoute.Skill({ params: { name: "mulch" } }), has("Follow the steps.")],
      ] as const) {
        const { play, release } = yield* openSkills(route, set, { holding: "ReadSkills" });
        assert.equal(play.root.query(tabs), undefined);
        yield* play.expect(alert).toBeAbsent();
        yield* play.expect(has("There’s no skill")).toBeAbsent();
        yield* release;
        yield* play.expect(loaded).toExist();
      }
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a set that doesn't load says so and can be tried again",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, settle, accept } = yield* openSkills(AppRoute.Skills(), set, {
        refused: [["ReadSkills", new StorageUnavailable()]],
      });

      yield* play.expect(alert).toHaveText(/^Unable to load your skills\./u);
      accept("ReadSkills");
      yield* play.click(button("Try again"));
      yield* settle;
      yield* play.expect(alert).toBeAbsent();
      assert(play.root.query(link(/mulch/u)));

      const { play: refused } = yield* openSkills(AppRoute.Skills(), set, {
        refused: [["ReadSkills", new Denied()]],
      });

      yield* refused.expect(alert).toExist();
      yield* refused.expect(has("FleetFrog will try again")).toBeAbsent();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a failed refresh keeps the skills on screen and says they may be out of date",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, change, refuse, accept, settle } = yield* openSkills(AppRoute.Skills(), set);
      const notice = has("Couldn’t refresh your skills. It may be out of date.");

      refuse("ReadSkills", new StorageUnavailable());
      yield* change((current) => current);
      yield* play.expect(notice).toExist();
      yield* play.expect(has("How to mulch.")).toExist();

      accept("ReadSkills");
      yield* play.click(button("Try again"));
      yield* settle;
      assert.equal(play.root.query(notice), undefined);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "the tabs count what they hold, open in turn and stay current on the pages under them",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, visit, address } = yield* openSkills(AppRoute.Skills(), set);

      const current = () =>
        Locator.all(
          play.root.container,
          link(/./u).pipe(Locator.and(Locator.attr("aria-current", "page")), Locator.inside(tabs)),
        ).map(Locator.textOf);

      for (const [href, tab] of [
        ["/skills/draft", "Draft1"],
        ["/skills/draft/publish", "Draft1"],
        ["/skills/machines", "Machines1"],
        ["/skills/versions", "Versions1"],
        ["/skills/versions/1", "Versions1"],
        ["/skills", "Set2"],
      ] as const) {
        yield* visit(href);
        assert.equal(address(), href);
        assert.deepEqual(current(), [tab]);
        assert.equal(
          Locator.all(play.root.container, HtmlLocator.role("heading", { level: 1 })).length,
          1,
        );
      }
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
