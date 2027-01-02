import { Effect } from "effect";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { ActionChanged } from "@fleetfrog/protocol/dashboard/clientActions";
import { testEffect } from "@fleetfrog/testing/effectTest";

import {
  draftOf,
  openSkills,
  orchardSkills,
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

const radio = (name: string, file: string) =>
  HtmlLocator.role("radio", { name }).pipe(Locator.inside(region(file)));

const steps = (first: string, last: string) =>
  skillText("graft", [first, "Match the bark.", "Bind it.", "Keep it shaded.", last].join("\n"));

const newer = { ...orchardSkills, commit: "d".repeat(40) };

const base = skillItem(
  "graft",
  [
    skillFile("SKILL.md", steps("Cut at an angle.", "Seal it.")),
    skillFile("notes.md", "Spring.\n"),
  ],
  orchardSkills,
);

const update = skillItem(
  "graft",
  [
    skillFile("SKILL.md", steps("Cut at a steep angle.", "Seal it.")),
    skillFile("notes.md", "Spring.\n"),
    skillFile("scripts/bind.sh", "#!/bin/sh\n", { executable: true }),
    skillFile("seeds.md", "Their seeds.\n"),
  ],
  newer,
);

const edited = skillItem(
  "graft",
  [
    skillFile("SKILL.md", steps("Cut at a shallow angle.", "Seal it with wax.")),
    skillFile("notes.md", "Spring, after frost.\n"),
    skillFile("seeds.md", "My seeds.\n"),
  ],
  orchardSkills,
);

const published = setOf([versionOf(1, [base, skillItem("mulch")])]);
const updates = [{ base, update }];
const reviewing = AppRoute.SkillUpdate({ params: { name: "graft" } });

test(
  "a skill with a newer copy says so, and the update can be read and added to the draft",
  testEffect(() =>
    Effect.gen(function* () {
      const opened = yield* openSkills(AppRoute.Skills(), published, { updates });
      const { play, follow, address, applied } = opened;

      yield* play
        .expect(Locator.tag("li").pipe(Locator.inside(region("Imported skills"))))
        .toHaveText(/Update$/u);
      yield* play.expect(button(/^Updates/u)).toExist();

      yield* follow("graft");
      yield* play
        .expect(
          has(
            "There’s a newer copy in example/orchard-skills. Nothing changes until you add it to the draft.",
          ),
        )
        .toExist();

      yield* follow("Review update");
      assert.equal(address(), "/skills/set/graft/update");
      yield* play.expect(heading("Update for graft")).toExist();
      yield* play.expect(has("example/orchard-skills · ccccccc → ddddddd")).toExist();
      yield* play
        .expect(link("Compare on GitHub"))
        .toHaveAttribute(
          "href",
          `https://github.com/example/orchard-skills/compare/${"c".repeat(40)}...${"d".repeat(40)}`,
        );
      yield* play.expect(has("3 files changed in the repository.")).toExist();
      yield* play.expect(has("Choose what to keep")).toBeAbsent();

      assert.deepEqual(
        Locator.all(
          play.root.container,
          Locator.tag("section").pipe(Locator.inside(region("graft"))),
        ).map((section) => section.attrs["aria-label"]),
        ["scripts/bind.sh", "SKILL.md", "seeds.md"],
      );
      yield* play
        .expect(Locator.tag("ins").pipe(Locator.inside(region("SKILL.md"))))
        .toHaveText("Cut at a steep angle.");

      yield* play.click(button("Add update to draft"));
      assert.equal(address(), "/skills/set/graft");
      yield* play.expect(has("Added the update to the draft")).toExist();
      assert.deepEqual(applied, [
        { name: "graft", checksum: base.checksum, commit: newer.commit, choices: [] },
      ]);
      assert.deepEqual((yield* opened.draft)[0]?.item?.source, newer);
      yield* play.expect(link("Review update")).toBeAbsent();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "your edits are kept, and a file both sides changed waits for a choice",
  testEffect(() =>
    Effect.gen(function* () {
      const opened = yield* openSkills(
        reviewing,
        { ...published, draft: [draftOf("graft", edited)] },
        { updates },
      );

      const { play, applied, address } = opened;
      const add = button("Add update to draft");

      yield* play.expect(has("Your own edits to this skill are kept.")).toExist();
      yield* play
        .expect(has("Choose what to keep in 2 files before you add the update."))
        .toExist();
      yield* play.expect(add).toHaveAttribute("aria-disabled", "true");
      yield* play.click(add);
      yield* play.expectIgnored();
      assert.deepEqual(applied, []);

      yield* play.expect(has("Line 8")).toExist();
      yield* play.change(radio("The repository’s", "SKILL.md"), { checked: true });
      yield* play.expect(has("Choose what to keep in 1 file before you add the update.")).toExist();
      yield* play.change(radio("Yours", "seeds.md"), { checked: true });
      yield* play.expect(has("Choose what to keep in")).toBeAbsent();

      yield* play.click(add);
      assert.equal(address(), "/skills/set/graft");

      const [sent] = applied;
      assert(sent);
      assert.equal(sent.checksum, edited.checksum);
      assert.deepEqual(
        sent.choices.map((choice) =>
          "take" in choice ? choice : [choice.path, new TextDecoder().decode(choice.contents)],
        ),
        [
          ["SKILL.md", steps("Cut at a steep angle.", "Seal it with wax.")],
          { path: "seeds.md", take: "mine" },
        ],
      );

      assert.deepEqual((yield* opened.draft)[0]?.item?.files.map(({ path }) => path).toSorted(), [
        "SKILL.md",
        "notes.md",
        "scripts/bind.sh",
        "seeds.md",
      ]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an update that changed while it was read isn't added, and says to look again",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, refuse, address } = yield* openSkills(reviewing, published, { updates });

      refuse("ApplySkillUpdate", new ActionChanged());
      yield* play.click(button("Add update to draft"));

      yield* play
        .expect(HtmlLocator.role("alert"))
        .toHaveText(
          "This skill or its update changed while you were reading. Check the changes below, then add the update again.",
        );
      assert.equal(address(), "/skills/set/graft/update");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a skill without an update says so, and a source that can't be checked gives the reason",
  testEffect(() =>
    Effect.gen(function* () {
      const opened = yield* openSkills(reviewing, published, {
        unchecked: [["graft", "example/orchard-skills has no branch, tag or commit called main."]],
      });

      const { play, follow, visit, address } = opened;

      yield* play.expect(heading("There’s no update for graft")).toExist();
      yield* follow("Open graft");
      assert.equal(address(), "/skills/set/graft");
      yield* play
        .expect(
          has("Couldn’t check. example/orchard-skills has no branch, tag or commit called main."),
        )
        .toExist();

      yield* visit("/skills");
      yield* play
        .expect(Locator.tag("li").pipe(Locator.inside(region("Imported skills"))))
        .toHaveText(/PublishedCan’t check for updates$/u);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "checking now asks the hub, and shows an update it finds",
  testEffect(() =>
    Effect.gen(function* () {
      const opened = yield* openSkills(AppRoute.Skills(), published, { arriving: updates });
      const { play, checks, hold, release } = opened;
      const row = Locator.tag("li").pipe(Locator.inside(region("Imported skills")));

      yield* play.expect(row).toHaveText(/Published$/u);
      yield* play.expect(button(/^Updates/u)).toBeAbsent();

      yield* hold("CheckSkillSources");
      yield* play.click(button("Check now"));
      yield* play.expect(has("Checking for updates…")).toExist();
      yield* release;

      assert.equal(checks(), 1);
      yield* play.expect(row).toHaveText(/Update$/u);
      yield* play.expect(has("Checked for updates")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
