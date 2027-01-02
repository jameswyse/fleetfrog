import { Effect } from "effect";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { ActionChanged } from "@fleetfrog/protocol/dashboard/clientActions";
import { StorageUnavailable } from "@fleetfrog/protocol/domain/storageUnavailable";
import { testEffect } from "@fleetfrog/testing/effectTest";

import {
  binaryFile,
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

      yield* play
        .expect(
          has("Your own edits are kept, except where you choose the repository’s version below."),
        )
        .toExist();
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
          "This skill or its update changed while you were reading, so nothing was added. Check the changes below, then add the update again.",
        );
      assert.equal(address(), "/skills/set/graft/update");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a newer update that arrives while one is read doesn't replace it, and isn't added unread",
  testEffect(() =>
    Effect.gen(function* () {
      const newest = skillItem(
        "graft",
        [skillFile("SKILL.md", steps("Cut straight.", "Seal it."))],
        { ...orchardSkills, commit: "e".repeat(40) },
      );

      const opened = yield* openSkills(reviewing, published, { updates });
      const { play, arrive, applied, address } = opened;

      yield* arrive({ base, update: newest });
      yield* play.expect(has("example/orchard-skills · ccccccc → ddddddd")).toExist();
      yield* play
        .expect(Locator.tag("ins").pipe(Locator.inside(region("SKILL.md"))))
        .toHaveText("Cut at a steep angle.");

      yield* play.click(button("Add update to draft"));
      assert.deepEqual(
        applied.map(({ commit }) => commit),
        [newer.commit],
      );
      assert.deepEqual(yield* opened.draft, []);
      assert.equal(address(), "/skills/set/graft/update");
      yield* play.expect(HtmlLocator.role("alert")).toHaveText(/so nothing was added/u);
      yield* play.expect(has("example/orchard-skills · ccccccc → eeeeeee")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "choices made for an update that changed can't be sent for the one that replaced it",
  testEffect(() =>
    Effect.gen(function* () {
      const newest = skillItem(
        "graft",
        [
          skillFile("SKILL.md", steps("Cut straight.", "Seal it.")),
          skillFile("notes.md", "Spring.\n"),
          skillFile("seeds.md", "Newer seeds.\n"),
        ],
        { ...orchardSkills, commit: "e".repeat(40) },
      );

      const opened = yield* openSkills(
        reviewing,
        { ...published, draft: [draftOf("graft", edited)] },
        { updates },
      );

      const { play, arrive, applied, hold, release, refuse, accept } = opened;
      const add = button("Add update to draft");
      const choice = HtmlLocator.role("radio");

      yield* play.change(radio("The repository’s", "SKILL.md"), { checked: true });
      yield* play.change(radio("Yours", "seeds.md"), { checked: true });
      yield* arrive({ base, update: newest });
      yield* hold("ReadSkillUpdate");
      yield* play.click(add);

      assert.equal(applied.length, 1);
      yield* play.expect(choice).toBeAbsent();
      yield* play.expect(add).toBeAbsent();

      refuse("ReadSkillUpdate", new StorageUnavailable());
      yield* release;
      yield* play.expect(choice).toBeAbsent();
      yield* play.expect(add).toBeAbsent();

      accept("ReadSkillUpdate");
      yield* play.click(button("Try again"));
      yield* play.expect(has("example/orchard-skills · ccccccc → eeeeeee")).toExist();
      yield* play.expect(add).toHaveAttribute("aria-disabled", "true");
      yield* play.click(add);
      yield* play.expectIgnored();
      assert.equal(applied.length, 1);
      assert.deepEqual(
        (yield* opened.draft).map(({ item }) => item?.checksum),
        [edited.checksum],
      );
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a file whose line endings differ from the repository's is kept or replaced whole",
  testEffect(() =>
    Effect.gen(function* () {
      const mine = steps("Cut at a shallow angle.", "Seal it.").replaceAll("\n", "\r\n");

      const windows = skillItem(
        "graft",
        [skillFile("SKILL.md", mine), skillFile("notes.md", "Spring.\n")],
        orchardSkills,
      );

      const opened = yield* openSkills(
        reviewing,
        { ...published, draft: [draftOf("graft", windows)] },
        { updates },
      );

      const { play, applied } = opened;

      yield* play.expect(has("Line 8")).toBeAbsent();
      yield* play.change(radio("Yours", "SKILL.md"), { checked: true });
      yield* play.click(button("Add update to draft"));

      assert.deepEqual(applied[0]?.choices, [{ path: "SKILL.md", take: "mine" }]);
      assert.equal(
        (yield* opened.draft)[0]?.item?.files.find(({ path }) => path === "SKILL.md")?.checksum,
        windows.files.find(({ path }) => path === "SKILL.md")?.checksum,
      );
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a file the repository made executable says your copy becomes executable too",
  testEffect(() =>
    Effect.gen(function* () {
      const text = skillFile("SKILL.md", skillText("graft"));

      const tool = (byte: number, executable = false) =>
        binaryFile("bin/tool", [0, 255, byte], { executable });

      const before = skillItem("graft", [text, tool(1)], orchardSkills);
      const mine = skillItem("graft", [text, tool(2)], orchardSkills);
      const theirs = skillItem("graft", [text, tool(3, true)], newer);

      const opened = yield* openSkills(
        reviewing,
        { ...setOf([versionOf(1, [before])]), draft: [draftOf("graft", mine)] },
        { updates: [{ base: before, update: theirs }] },
      );

      const { play } = opened;

      yield* play
        .expect(
          has("Your own edits are kept, except where you choose the repository’s version below."),
        )
        .toExist();
      yield* play.expect(has("Becomes executable")).toExist();
      yield* play.change(radio("Yours", "bin/tool"), { checked: true });
      yield* play.click(button("Add update to draft"));

      const kept = (yield* opened.draft)[0]?.item?.files.find(({ path }) => path === "bin/tool");
      assert.equal(kept?.checksum, tool(2).checksum);
      assert.equal(kept?.executable, true);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "files with awkward names wait for a choice like any other",
  testEffect(() =>
    Effect.gen(function* () {
      const text = skillFile("SKILL.md", skillText("graft"));

      const files = (line: string, byte: number) => [
        text,
        skillFile("constructor", `${line}\n`),
        binaryFile("field notes.bin", [0, 255, byte]),
      ];

      const before = skillItem("graft", files("Spring.", 1), orchardSkills);
      const mine = skillItem("graft", files("Autumn.", 2), orchardSkills);
      const theirs = skillItem("graft", files("Winter.", 3), newer);

      const opened = yield* openSkills(
        reviewing,
        { ...setOf([versionOf(1, [before])]), draft: [draftOf("graft", mine)] },
        { updates: [{ base: before, update: theirs }] },
      );

      const { play, applied } = opened;
      const add = button("Add update to draft");

      yield* play
        .expect(has("Choose what to keep in 2 files before you add the update."))
        .toExist();
      yield* play.expect(add).toHaveAttribute("aria-disabled", "true");

      assert.deepEqual(
        Locator.all(
          play.root.container,
          HtmlLocator.role("radio").pipe(Locator.inside(region("field notes.bin"))),
        ).map((each) => each.attrs["aria-describedby"]),
        ["keep-1-mine", "keep-1-theirs"],
      );

      yield* play.change(radio("The repository’s", "constructor"), { checked: true });
      yield* play.change(radio("Yours", "field notes.bin"), { checked: true });
      yield* play.click(add);

      assert.deepEqual(
        applied[0]?.choices.map((choice) =>
          "take" in choice ? choice : [choice.path, new TextDecoder().decode(choice.contents)],
        ),
        [["constructor", "Winter.\n"], { path: "field notes.bin", take: "mine" }],
      );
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

      yield* play.expect(heading("Update for graft")).toExist();
      yield* play
        .expect(HtmlLocator.role("heading", { name: "There’s no update for graft", level: 2 }))
        .toExist();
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

test(
  "a skill with an update that can't be checked any more shows both, and a removed skill isn't checked",
  testEffect(() =>
    Effect.gen(function* () {
      const opened = yield* openSkills(AppRoute.Skills(), published, {
        updates,
        unchecked: [["graft", "example/orchard-skills is no longer on GitHub."]],
      });

      const { play, change } = opened;

      yield* play
        .expect(Locator.tag("li").pipe(Locator.inside(region("Imported skills"))))
        .toHaveText(/UpdateCan’t check for updates$/u);
      yield* play.expect(has("couldn’t check 1 skill")).toExist();

      yield* change((current) => ({ ...current, draft: [draftOf("graft", null)] }));
      yield* play.expect(button("Check now")).toBeAbsent();
      assert.equal(opened.checks(), 0);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
