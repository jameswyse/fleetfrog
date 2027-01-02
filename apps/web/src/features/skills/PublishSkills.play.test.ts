import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { ActionChanged, InvalidAction } from "@fleetfrog/protocol/dashboard/clientActions";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { testEffect } from "@fleetfrog/testing/effectTest";

import {
  draftOf,
  fern,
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
const include = (name: string) => HtmlLocator.role("checkbox", { name: `Include ${name}` });
const has = (text: string) => Locator.text(text);

const withBody = (body: string) =>
  skillItem("mulch", [skillFile("SKILL.md", skillText("mulch", body))]);

const mulch = withBody("Spread it thickly.");
const [graft, prune] = [skillItem("graft"), skillItem("prune")];
const published = [versionOf(1, [withBody("Spread it thinly."), prune])];

const set = setOf(published, [
  draftOf("mulch", mulch),
  draftOf("graft", graft),
  draftOf("prune", null),
]);

const review = AppRoute.SkillsReview();
const changedNotice = has("changed after you opened this page");

test(
  "only the included changes are published, and the rest stay in the draft",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, publishes, address, current } = yield* openSkills(review, set);

      yield* play.expect(HtmlLocator.role("heading", { name: "Publish v2", level: 1 })).toExist();
      yield* play
        .expect(has("3 of 3 changes included. The whole set becomes version 2."))
        .toExist();

      yield* play.click(include("graft"));
      yield* play.click(include("prune"));
      yield* play
        .expect(has("1 of 3 changes included. The whole set becomes version 2."))
        .toExist();
      yield* play.expect(has("graft and prune stay in the draft.")).toExist();

      yield* play.click(include("mulch"));
      yield* play.expect(button("Publish v2")).toHaveAttribute("aria-disabled", "true");
      yield* play.click(button("Publish v2"));
      yield* play.expectIgnored();
      assert.deepEqual(publishes, []);

      yield* play.click(include("mulch"));
      yield* play.click(include("prune"));
      yield* play.click(button("Publish v2"));

      assert.deepEqual(publishes, [
        {
          after: 1,
          changes: [
            { name: "mulch", checksum: mulch.checksum },
            { name: "prune", checksum: null },
          ],
        },
      ]);
      assert.equal(address(), "/skills/machines");
      assert.deepEqual(
        (yield* current).draft.map(({ name }) => name),
        ["graft"],
      );
      yield* play.expect(has("Published v2. 1 change remains in the draft.")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a new skill a client wrote opens every file, and one the person wrote opens its main file",
  testEffect(() =>
    Effect.gen(function* () {
      const withNotes = (name: "graft" | "weed", text: string) =>
        skillItem(name, [skillFile("SKILL.md", skillText(name)), skillFile("setup.py", text)]);

      const { play } = yield* openSkills(
        review,
        setOf(published, [
          draftOf("graft", withNotes("graft", "print('bind')\n"), "Workshop"),
          draftOf("weed", withNotes("weed", "print('pull')\n")),
        ]),
      );

      yield* play.expect(has("print('bind')").pipe(Locator.inside(region("graft")))).toExist();
      yield* play.expect(has("print('pull')")).toBeAbsent();

      const textOf = (name: string) =>
        Locator.all(play.root.container, region(name)).map((card) => Locator.textOf(card));

      assert.match(textOf("graft")[0], /Edited by Workshop/u);
      assert.notContains(textOf("weed")[0] ?? "", "Edited by");
    }),
  ),
);

test(
  "a change made elsewhere has to be looked at before it can be published",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, change, publishes } = yield* openSkills(review, set);
      const newer = withBody("Spread it everywhere.");
      yield* play.click(include("graft"));
      yield* play.expect(changedNotice).toBeAbsent();

      yield* change(() =>
        setOf(
          [versionOf(2, [withBody("Spread it thinly."), prune]), ...published],
          [draftOf("mulch", newer), draftOf("graft", graft), draftOf("weed", skillItem("weed"))],
        ),
      );

      yield* play.expect(changedNotice).toExist();
      yield* play.expect(include("mulch")).toBeDisabled();
      yield* play.click(button(/^Publish v/u));
      yield* play.expectIgnored();
      assert.deepEqual(publishes, []);

      yield* play.click(button("Show the latest changes"));
      yield* play.expect(changedNotice).toBeAbsent();
      yield* play
        .expect(HtmlLocator.role("heading", { name: "Publish v3", level: 1 }))
        .toBeFocused();
      yield* play.expect(region("weed")).toExist();
      yield* play.expect(include("graft")).toBeChecked(false);
      yield* play.click(button("Publish v3"));

      assert.deepEqual(publishes, [
        {
          after: 2,
          changes: [
            { name: "mulch", checksum: newer.checksum },
            { name: "weed", checksum: skillItem("weed").checksum },
          ],
        },
      ]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a refused publish explains why, keeps the choices and can be tried again",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, refuse, accept, publishes, address } = yield* openSkills(review, set);
      const alert = HtmlLocator.role("alert");
      yield* play.click(include("graft"));

      refuse("PublishSkills", new InvalidAction({ reason: "The hub is short of space." }));
      yield* play.click(button("Publish v2"));
      yield* play.expect(alert).toHaveText("The hub is short of space.");
      yield* play.expect(include("graft")).toBeChecked(false);

      refuse("PublishSkills", new ActionChanged());
      yield* play.click(button("Publish v2"));
      yield* play.expect(alert).toHaveText(/so nothing was published/u);

      accept("PublishSkills");
      yield* play.click(button("Publish v2"));
      assert.equal(publishes.length, 3);
      assert.equal(address(), "/skills/machines");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a publish that went out without an answer says so and links to the versions",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hold, change, settle, publishes } = yield* openSkills(review, set);
      const alert = HtmlLocator.role("alert");

      const unconfirmed =
        "Couldn’t confirm this with your hub. Check whether it worked before you try again.";

      yield* hold("PublishSkills");
      yield* play.click(button("Publish v2"));
      yield* TestClock.adjust("15 seconds");
      yield* settle;
      yield* play.expect(alert).toHaveText(unconfirmed);
      yield* play.expect(has("Nothing to publish")).toBeAbsent();

      yield* change(() => setOf([versionOf(2, [mulch, graft]), ...published]));
      yield* play.expect(has("Nothing to publish")).toExist();
      yield* play.expect(alert).toHaveText(unconfirmed);
      yield* play.expect(link("See versions")).toHaveAttribute("href", "/skills/versions");
      yield* play.expect(link("Browse set")).toBeAbsent();
      assert.equal(publishes.length, 1);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a skill called publish shows beside the section that publishes it",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, publishes } = yield* openSkills(
        review,
        setOf(published, [draftOf("publish", skillItem("publish"))]),
      );

      yield* play.expect(link("publish")).toHaveAttribute("href", "/skills/set/publish");
      yield* play.expect(include("publish")).toBeChecked(true);
      yield* play.click(button("Publish v2").pipe(Locator.inside(region("Publish"))));
      assert.deepEqual(
        publishes.map(({ changes }) => changes.map(({ name }) => name)),
        [["publish"]],
      );
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "the page says which machines will install the version",
  testEffect(() =>
    Effect.gen(function* () {
      const moss = {
        ...fern,
        id: MachineId.make("22222222-0000-4000-8000-000000000000"),
        customName: "Moss",
        allowsSkills: false,
      };

      for (const [machines, sentence] of [
        [[], "No machines are paired yet, so nothing installs it."],
        [[moss], "No machine allows skills yet. Allow skills on each machine to install it."],
        [[fern], "Your machine installs it when connected."],
        [[fern, moss], "1 of 2 machines install it when connected. The others don’t allow skills."],
      ] as const) {
        const { play } = yield* openSkills(review, set, { machines });

        const status = play.root.get(
          HtmlLocator.role("status").pipe(Locator.inside(region("Publish"))),
        );

        assert(Locator.textOf(status).includes(sentence), Locator.textOf(status));
      }

      const shared = yield* openSkills(review, set, { machines: [fern], neighbours: [moss] });

      const sentence = Locator.textOf(
        shared.play.root.get(HtmlLocator.role("status").pipe(Locator.inside(region("Publish")))),
      );

      assert(sentence.includes("Your machine installs it when connected."), sentence);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an empty draft has nothing to publish, until a change arrives",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, change, publishes } = yield* openSkills(review, setOf(published));
      yield* play.expect(has("Nothing to publish")).toExist();
      yield* play.expect(link("Browse set")).toHaveAttribute("href", "/skills");

      yield* change(() => set);
      yield* play.expect(has("The draft has no changes.")).toBeAbsent();
      yield* play.click(button("Show the latest changes"));
      yield* play.click(button("Publish v2"));
      assert.equal(publishes[0]?.changes.length, 3);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
