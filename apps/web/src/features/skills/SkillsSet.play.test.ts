import { Effect } from "effect";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { ActionChanged, InvalidAction } from "@fleetfrog/protocol/dashboard/clientActions";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { startingText } from "./startingText.ts";
import {
  draftOf,
  instructions,
  loadsOf,
  openSkills,
  orchardSkills,
  setOf,
  skillItem,
  versionOf,
} from "./testSkills.ts";

const button = (name: string | RegExp) => HtmlLocator.role("button", { name });
const link = (name: string | RegExp) => HtmlLocator.role("link", { name });
const region = (name: string) => HtmlLocator.role("region", { name });
const field = (name: string) => HtmlLocator.role("textbox", { name });
const dialog = HtmlLocator.role("dialog", { name: "New skill" });

const agents = instructions("AGENTS.md", "Water in the morning.\n");
const graft = skillItem("graft", undefined, orchardSkills);
const [mulch, prune] = [skillItem("mulch"), skillItem("prune")];
const published = setOf([versionOf(1, [agents, graft, mulch, prune])]);
const loads = [loadsOf("mulch", 1200), loadsOf("graft", 1)];

const empty = setOf([]);

type Play = Effect.Success<ReturnType<typeof openSkills>>["play"];

const rows = (play: Play, group: string) =>
  Locator.all(play.root.container, Locator.tag("li").pipe(Locator.inside(region(group)))).map(
    Locator.textOf,
  );

const groupsShown = (play: Play) =>
  ["Instructions", "Your skills", "Imported skills"].filter((name) =>
    play.root.query(region(name)),
  );

const fillIn = Effect.fnUntraced(function* (play: Play, name: string, description: string) {
  yield* play.type(field("Name"), name);
  yield* play.type(field("Description"), description);
  yield* play.submit(field("Name"));
});

test(
  "instructions, your skills and imported skills are separate lists with loads and draft changes",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openSkills(
        AppRoute.Skills(),
        {
          ...published,
          draft: [
            draftOf("CLAUDE.md", instructions("CLAUDE.md", "Be brief.\n"), "Notebook"),
            draftOf("prune", null),
          ],
        },
        { loads },
      );

      const [first, second, ...others] = rows(play, "Instructions");
      assert(first && second);
      assert.equal(others.length, 0);
      assert.match(first, /AGENTS\.md.*Codex and other agents.*22 bytes.*v1.*Published/u);
      assert.match(second, /CLAUDE\.md.*Claude Code.*Notebook.*Draft/u);

      const [most, fewest] = rows(play, "Your skills");
      assert(most && fewest);
      assert.match(most, /mulch.*How to mulch\..*1,200loads.*Published/u);
      assert.match(fewest, /prune.*0loads.*Removed/u);
      assert.match(rows(play, "Imported skills").join(), /graft.*example\/orchard-skills.*1load/u);

      yield* play.expect(link("mulch")).toHaveAttribute("href", "/skills/set/mulch");
      yield* play.expect(link("Publish…")).toHaveAttribute("href", "/skills/draft/publish");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a search and a filter narrow the lists and stay in the address",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, address } = yield* openSkills(AppRoute.Skills(), published, { loads });
      const searchBox = HtmlLocator.role("searchbox", { name: "Search skills and instructions" });

      yield* play.click(button("Search skills and instructions"));
      yield* play.type(searchBox, "how to");
      assert.equal(address(), "/skills?q=how+to");
      assert.deepEqual(groupsShown(play), ["Your skills", "Imported skills"]);

      yield* play.click(button(/^Unused/u));
      assert.equal(address(), "/skills?q=how+to&show=unused");
      assert.deepEqual(groupsShown(play), ["Your skills"]);
      yield* play.expect(link("prune")).toExist();
      yield* play.expect(link("mulch")).toBeAbsent();

      yield* play.type(searchBox, "graft");
      yield* play.expect(Locator.text("Nothing matched “graft”.")).toExist();
      yield* play.click(button("Clear filters").pipe(Locator.and(Locator.text("Clear filters"))));
      assert.equal(address(), "/skills");
      assert.equal(groupsShown(play).length, 3);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "sorting and showing a whole long list stay in the address, and folding hides the rows",
  testEffect(() =>
    Effect.gen(function* () {
      const many = ["bed", "compost", "dig", "edge", "fork", "graft"].map((name) =>
        skillItem(name),
      );

      const { play, address } = yield* openSkills(AppRoute.Skills(), setOf([versionOf(1, many)]), {
        loads: [loadsOf("fork", 5)],
      });

      const names = () => rows(play, "Your skills").map((row) => /^[a-z]+/u.exec(row)?.[0]);

      assert.deepEqual(names(), ["fork", "bed", "compost", "dig"]);
      yield* play.click(button("Show all 6 your skills"));
      assert.equal(address(), "/skills?all=%5B%22yours%22%5D");
      assert.equal(names().length, 6);

      yield* play.change(HtmlLocator.role("combobox", { name: "Sort skills by" }), "fewest");
      assert(address()?.includes("sort=fewest"));
      assert.equal(names().at(-1), "fork");

      yield* play.click(button("Show fewer your skills"));
      assert.equal(address(), "/skills?sort=fewest");

      yield* play.click(button(/^Your skills/u));
      assert.equal(names().length, 0);
      yield* play.expect(button(/^Your skills/u)).toHaveAttribute("aria-expanded", "false");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "compact rows are saved as a preference",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openSkills(AppRoute.Skills(), published, { loads });
      const pressed = () => play.root.get(button("Compact")).attrs?.["aria-pressed"];
      assert.equal(pressed(), "false");
      yield* play.click(button("Compact"));
      assert.equal(pressed(), "true");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an empty set offers a first skill, and adding it opens its starting text",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, edits, address } = yield* openSkills(AppRoute.Skills(), empty);

      yield* play.expect(Locator.text("No skills or instructions yet")).toExist();
      yield* play
        .expect(link("Add AGENTS.md"))
        .toHaveAttribute("href", "/skills/set/AGENTS.md?edit=true");

      yield* play.click(button("New skill"));
      yield* fillIn(play, "release-notes", "Write release notes.");

      assert.deepEqual(edits, [
        {
          name: "release-notes",
          checksum: null,
          edit: {
            _tag: "ChangeFiles",
            write: [
              {
                path: "SKILL.md",
                contents: new TextEncoder().encode(
                  startingText("release-notes", "Write release notes."),
                ),
              },
            ],
            remove: [],
          },
        },
      ]);
      assert.equal(address(), "/skills/set/release-notes?edit=true");
      yield* play.expect(dialog).toBeAbsent();
      yield* play
        .expect(field("Text of SKILL.md"))
        .toHaveValue(startingText("release-notes", "Write release notes."));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a new skill opens once the set has it, without first claiming it doesn't exist",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hold, release, address } = yield* openSkills(AppRoute.Skills(), published);

      yield* play.click(button("Add to the draft"));
      yield* play.click(button("New skill"));
      yield* play.type(field("Name"), "sow");
      yield* play.type(field("Description"), "Sow seeds.");
      yield* hold("ReadSkills", "EditSkillsDraft");
      yield* play.submit(field("Name"));
      yield* play.expect(Locator.text("There’s no skill called sow")).toBeAbsent();
      yield* release;
      assert.equal(address(), "/skills/set/sow?edit=true");
      yield* play.expect(field("Text of SKILL.md")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a new skill needs a free, valid name and a description, and a refusal keeps what was typed",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, edits, refuse } = yield* openSkills(AppRoute.Skills(), published);

      yield* play.click(button("Add to the draft"));
      yield* play.click(button("New skill"));
      yield* fillIn(play, "Release Notes", " ");
      yield* play
        .expect(Locator.text("Use up to 64 lowercase letters, numbers and single hyphens."))
        .toExist();
      yield* play.expect(Locator.text("Say when agents should use this skill.")).toExist();

      yield* fillIn(play, "mulch", "Mulch beds.");
      yield* play.expect(Locator.text("There’s already a skill with this name.")).toExist();
      assert.deepEqual(edits, []);

      refuse("EditSkillsDraft", new InvalidAction({ reason: "The set can hold 300 items." }));
      yield* fillIn(play, "sow", "Sow seeds.");
      yield* play.expect(HtmlLocator.role("alert")).toHaveText("The set can hold 300 items.");
      yield* play.expect(field("Description")).toHaveValue("Sow seeds.");

      refuse("EditSkillsDraft", new ActionChanged());
      yield* play.submit(field("Name"));
      yield* play.expect(Locator.text("There’s already a skill with this name.")).toExist();

      yield* play.click(button("Cancel"));
      yield* play.expect(dialog).toBeAbsent();
      yield* play.expect(button("Add to the draft")).toBeFocused();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
