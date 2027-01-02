import { Effect } from "effect";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { InvalidAction } from "@fleetfrog/protocol/dashboard/clientActions";
import { StorageUnavailable } from "@fleetfrog/protocol/domain/storageUnavailable";
import { testEffect } from "@fleetfrog/testing/effectTest";

import {
  draftOf,
  openSkills,
  setOf,
  skillFile,
  skillItem,
  skillText,
  versionOf,
} from "./testSkills.ts";

const button = (name: string | RegExp) => HtmlLocator.role("button", { name });
const link = (name: string | RegExp) => HtmlLocator.role("link", { name });
const region = (name: string) => HtmlLocator.role("region", { name });
const heading = (name: string | RegExp) => HtmlLocator.role("heading", { name, level: 1 });
const has = (text: string) => Locator.text(text);

const withBody = (body: string) =>
  skillItem("mulch", [skillFile("SKILL.md", skillText("mulch", body))]);

const many = (["compost", "dig", "edge", "fork", "graft", "hoe"] as const).map((name) =>
  skillItem(name),
);

const prune = skillItem("prune");
const first = versionOf(1, [withBody("Spread it thinly."), ...many]);
const second = versionOf(2, [withBody("Spread it thickly."), prune], ["mulch", "prune"]);
const third = versionOf(3, [withBody("Spread it thinly."), prune], ["mulch"], { restoredFrom: 1 });
const set = setOf([third, second, first], [draftOf("weed", skillItem("weed"))]);
const options = { earlier: [second, first] };
const version = (number: number) => AppRoute.SkillsVersion({ params: { version: number } });

test(
  "versions are listed newest first with what each one changed, and open in turn",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, follow, address } = yield* openSkills(AppRoute.SkillsVersions(), set, options);

      const [newest, middle, oldest] = Locator.all(
        play.root.container,
        Locator.tag("li").pipe(Locator.inside(region("Versions"))),
      ).map(Locator.textOf);

      assert(newest && middle && oldest);
      assert.match(newest, /^v3 Current.*mulch.*1 change · Published again from v1/u);
      assert.match(middle, /^v2 mulch, prune.*2 changes/u);
      assert.match(oldest, /^v1 mulch, compost, dig, edge and 3 more.*7 changes/u);

      yield* follow(/^v2/u);
      assert.equal(address(), "/skills/versions/2");
      yield* play.expect(heading("Version 2")).toExist();
      yield* follow("Versions");
      assert.equal(address(), "/skills/versions");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a version is compared with the one before it, and the current one can't be published again",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openSkills(version(3), set, options);

      yield* play.expect(heading(/^Version 3/u)).toExist();
      yield* play.expect(has("1 change from v2.")).toExist();
      yield* play.expect(Locator.tag("del")).toHaveText("Spread it thickly.");
      yield* play.expect(Locator.tag("ins")).toHaveText("Spread it thinly.");
      yield* play.expect(link("mulch")).toHaveAttribute("href", "/skills/set/mulch?version=3");
      assert.equal(play.root.query(button(/^Publish as/u)), undefined);

      const { play: only } = yield* openSkills(version(1), setOf([first]));
      yield* only.expect(has("The first version.")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "publishing an older version again asks first, then restores it after the current one",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, restores, address, refuse, accept, current } = yield* openSkills(
        version(2),
        set,
        options,
      );

      yield* play.expect(has("8 changes from v1.")).toExist();

      yield* play.click(button("Publish as v4…"));
      yield* play.expect(has("Publish v2 again as v4?")).toExist();
      yield* play.click(button("Cancel"));
      yield* play.expect(HtmlLocator.role("dialog")).toBeAbsent();
      assert.deepEqual(restores, []);

      yield* play.click(button("Publish as v4…"));
      refuse("RestoreSkills", new InvalidAction({ reason: "The hub is short of space." }));
      yield* play.click(button("Publish v4"));
      yield* play.expect(HtmlLocator.role("alert")).toHaveText("The hub is short of space.");

      accept("RestoreSkills");
      yield* play.click(button("Publish v4"));
      assert.deepEqual(restores.at(-1), { after: 3, version: 2 });
      assert.equal(address(), "/skills/machines");
      yield* play.expect(has("Published v4")).toExist();
      assert.deepEqual(
        (yield* current).draft.map(({ name }) => name),
        ["weed"],
      );
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a version published elsewhere doesn't change the number the question asked about",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, change, restores, current } = yield* openSkills(version(2), set, options);
      const question = HtmlLocator.role("dialog", { name: "Publish v2 again as v4?" });
      yield* play.click(button("Publish as v4…"));
      yield* play
        .expect(has("Your draft changes are kept, and earlier versions stay as they are."))
        .toExist();

      const fourth = versionOf(4, [withBody("Spread it everywhere."), prune], ["mulch"]);
      yield* change(({ draft }) => setOf([fourth, third, second, first], draft));
      assert(play.root.query(Locator.text("Publish as v5…")));
      yield* play.expect(question).toExist();
      yield* play.click(button("Publish v4"));

      assert.deepEqual(restores, [{ after: 3, version: 2 }]);
      yield* play.expect(HtmlLocator.role("alert")).toHaveText(/so nothing was published/u);
      yield* play.expect(question).toExist();
      yield* play.expect(button("Publish v4")).toExist();
      assert.equal((yield* current).published?.number, 4);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an older version with the same files as the current one can't be published again",
  testEffect(() =>
    Effect.gen(function* () {
      const same = versionOf(2, third.items);

      const { play, restores } = yield* openSkills(version(2), setOf([third, same, first]), {
        earlier: [same, first],
      });

      yield* play
        .expect(
          has(
            "It has the same files as the current version, v3, so there’s nothing to publish again.",
          ),
        )
        .toExist();
      yield* play.click(button("Publish as v4…"));
      yield* play.expectIgnored();
      yield* play.expect(HtmlLocator.role("dialog")).toBeAbsent();
      assert.deepEqual(restores, []);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a version that doesn't load can be tried again, and one that doesn't exist links to the rest",
  testEffect(() =>
    Effect.gen(function* () {
      for (const [number, title] of [
        [2, /^Version 2/u],
        [3, /^Version 3/u],
      ] as const) {
        const { play, settle, refuse, accept, visit } = yield* openSkills(
          AppRoute.SkillsVersions(),
          set,
          options,
        );

        refuse("ReadSkillVersion", new StorageUnavailable());
        yield* visit(`/skills/versions/${number}`);
        yield* play.expect(has("Couldn’t load this version")).toExist();
        accept("ReadSkillVersion");
        yield* play.click(button("Try again"));
        yield* settle;
        yield* play.expect(heading(title)).toExist();
      }

      const { play: missing } = yield* openSkills(version(9), set, options);
      yield* missing.expect(has("There’s no version 9")).toExist();
      yield* missing.expect(link("See all versions")).toHaveAttribute("href", "/skills/versions");
      assert.equal(missing.root.query(button("Try again")), undefined);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "the current version doesn't wait forever for a version before it that can't be read",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openSkills(version(3), set);
      yield* play.expect(HtmlLocator.role("alert")).toExist();
      assert(play.root.query(button("Try again")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a set that was never published has no versions",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openSkills(AppRoute.SkillsVersions(), setOf([]));
      assert(play.root.query(has("Nothing is published yet")));
      yield* play.expect(link("View draft")).toHaveAttribute("href", "/skills/draft");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
