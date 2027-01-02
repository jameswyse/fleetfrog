import { Effect } from "effect";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { InvalidAction } from "@fleetfrog/protocol/dashboard/clientActions";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { openSkills, setOf, skillItem, versionOf } from "./testSkills.ts";

import type { FoundSkill } from "@fleetfrog/protocol/skills/skillImport";

const button = (name: string | RegExp) => HtmlLocator.role("button", { name });
const field = (name: string | RegExp) => HtmlLocator.role("textbox", { name });
const box = (name: string | RegExp) => HtmlLocator.role("checkbox", { name });
const dialog = HtmlLocator.role("dialog", { name: "Import from GitHub" });

const found = (
  name: string,
  path = `skills/${name}`,
  problem: string | null = null,
): FoundSkill => ({
  path,
  name,
  description: `How to ${name}.`,
  files: 3,
  size: 2048,
  problem,
});

type Play = Effect.Success<ReturnType<typeof openSkills>>["play"];

const said = (play: Play) => Locator.textOf(play.root.get(dialog));

const commit = "1a2b3c4".padEnd(40, "0");

const tools = {
  repository: "orchard/tools",
  ref: "main",
  commit,
  skills: [
    found("prune"),
    found("graft"),
    found("mulch"),
    found("Sow Seeds", "skills/Sow Seeds", "Its name, Sow Seeds, can’t be used."),
  ],
};

const published = setOf([versionOf(1, [skillItem("mulch")])]);

test(
  "the skills found in a repository can be chosen and are copied into the draft",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, finds, imports, draft, visit } = yield* openSkills(
        AppRoute.Skills(),
        published,
        {
          repositories: [tools],
        },
      );

      yield* play.click(button("Add to the draft"));
      yield* play.click(button("Import from GitHub"));
      yield* play.type(field("Repository"), "https://github.com/Orchard/Tools.git");
      yield* play.submit(field("Repository"));
      assert.deepEqual(finds, [{ repository: "Orchard/Tools" }]);

      assert.contains(said(play), "4 skills found in orchard/tools at main · 1a2b3c4");
      yield* play
        .expect(Locator.and(Locator.tag("p"), Locator.text("4 skills found in")))
        .toBeFocused();
      yield* play
        .expect(HtmlLocator.role("link", { name: "main · 1a2b3c4" }))
        .toHaveAttribute("href", `https://github.com/orchard/tools/tree/${commit}`);
      yield* play.expect(box(/^mulch/u)).toBeDisabled();
      assert.contains(said(play), "The set already has a skill called mulch.");
      yield* play.expect(box(/^Sow Seeds/u)).toBeDisabled();
      assert.contains(said(play), "Its name, Sow Seeds, can’t be used.");
      yield* play.expect(button("Import")).toBeDisabled();

      yield* play.click(box(/^prune/u));
      yield* play.click(box(/^graft/u));
      yield* play.click(button("Import 2 skills"));

      assert.deepEqual(imports, [
        {
          repository: "orchard/tools",
          ref: "main",
          commit,
          paths: ["skills/prune", "skills/graft"],
        },
      ]);
      assert.equal(play.root.query(dialog), undefined);
      assert.deepEqual(
        (yield* draft).map(({ name, item }) => [name, item?.source?.path]),
        [
          ["prune", "skills/prune"],
          ["graft", "skills/graft"],
        ],
      );
      assert.contains(
        Locator.textOf(play.root.get(HtmlLocator.role("region", { name: "Imported skills" }))),
        "prune",
      );

      yield* visit("/skills/set/prune");
      yield* play
        .expect(HtmlLocator.role("link", { name: "main · 1a2b3c4" }))
        .toHaveAttribute("href", `https://github.com/orchard/tools/tree/${commit}/skills/prune`);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a repository that isn't named, can't be read or has no skills says so and can be changed",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, finds, refuse } = yield* openSkills(AppRoute.Skills(), setOf([]), {
        repositories: [
          { ...tools, repository: "orchard/shed", skills: [] },
          { ...tools, repository: "orchard/one", ref: "v2", skills: [found("prune", "")] },
        ],
      });

      yield* play.click(button("Import from GitHub"));
      yield* play.type(field("Repository"), "orchard");
      yield* play.type(field(/^Branch, tag or commit/u), "two words");
      yield* play.submit(field("Repository"));
      assert.contains(said(play), "Enter a GitHub repository as owner/name, or paste its address.");
      assert.contains(said(play), "Enter one branch, tag or commit, without spaces.");
      yield* play.expect(field("Repository")).toBeFocused();
      assert.deepEqual(finds, []);

      yield* play.type(field("Repository"), "orchard/cellar");
      yield* play.submit(field("Repository"));
      yield* play.expect(field(/^Branch, tag or commit/u)).toBeFocused();

      yield* play.type(field("Repository"), "orchard/cellar");
      yield* play.type(field(/^Branch, tag or commit/u), "");
      yield* play.submit(field("Repository"));
      yield* play
        .expect(HtmlLocator.role("alert"))
        .toHaveText("GitHub has no public repository called orchard/cellar.");

      yield* play.type(field("Repository"), "orchard/shed");
      yield* play.submit(field("Repository"));
      assert.contains(
        said(play),
        "No skills found in orchard/shed at main · 1a2b3c4. A skill is a folder with a SKILL.md file.",
      );
      assert.equal(Locator.all(play.root.container, box(/./u)).length, 0);

      yield* play.click(button("Change repository"));
      yield* play.expect(field("Repository")).toBeFocused();
      yield* play.type(field("Repository"), "orchard/one");
      yield* play.type(field(/^Branch, tag or commit/u), "v2");
      yield* play.submit(field("Repository"));
      assert.deepEqual(finds.at(-1), { repository: "orchard/one", ref: "v2" });
      assert.contains(said(play), "1 skill found in orchard/one at v2 · 1a2b3c4");
      yield* play.expect(box(/^prune/u)).toBeChecked();

      refuse(
        "ImportSkills",
        new InvalidAction({ reason: "prune can’t be imported. It’s over 16 MiB." }),
      );
      yield* play.click(button("Import 1 skill"));
      yield* play
        .expect(HtmlLocator.role("alert"))
        .toHaveText("prune can’t be imported. It’s over 16 MiB.");
      yield* play.expect(box(/^prune/u)).toBeChecked();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
