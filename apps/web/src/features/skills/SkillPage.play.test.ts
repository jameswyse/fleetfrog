import { Effect } from "effect";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { InvalidAction } from "@fleetfrog/protocol/dashboard/clientActions";
import { testEffect } from "@fleetfrog/testing/effectTest";

import {
  draftOf,
  editedSet,
  instructions,
  openSkills,
  setOf,
  skillFile,
  skillItem,
  skillText,
  versionOf,
} from "./testSkills.ts";

import type { ItemName } from "@fleetfrog/protocol/skills/skillSet";

const button = (name: string | RegExp) => HtmlLocator.role("button", { name });
const link = (name: string | RegExp) => HtmlLocator.role("link", { name });
const region = (name: string) => HtmlLocator.role("region", { name });
const field = (name: string) => HtmlLocator.role("textbox", { name });
const dialog = (name: string) => HtmlLocator.role("dialog", { name });
const inDialog = (name: string) => button(name).pipe(Locator.inside(HtmlLocator.role("dialog")));
const has = (text: string) => Locator.text(text);

const script = skillFile("scripts/spread.sh", "echo spread\n", { executable: true });
const notes = skillFile("references/notes.md", "Use straw.\n");
const entry = skillFile("SKILL.md", skillText("mulch", "Spread it thickly."));
const mulch = skillItem("mulch", [entry, notes, script]);
const prune = skillItem("prune");
const published = versionOf(2, [mulch, prune], ["mulch"]);

const first = versionOf(1, [
  skillItem("mulch", [skillFile("SKILL.md", skillText("mulch", "Spread it thinly."))]),
  prune,
]);

const set = setOf([published, first]);
const options = { earlier: [first] };
const bytes = (text: string) => new TextEncoder().encode(text);

const skill = (name: ItemName, search: Parameters<typeof AppRoute.Skill>[0]["search"] = {}) =>
  AppRoute.Skill({ params: { name }, search });

const editor = (name: ItemName, path = "") => AppRoute.SkillEdit({ params: { name, "*": path } });
const editing = editor("mulch", "references/notes.md");
const notesText = field("Text of references/notes.md");

const writing = (path: string, text: string) => ({
  name: "mulch" as const,
  edit: {
    _tag: "ChangeFiles" as const,
    write: [{ path, contents: bytes(text) }],
    remove: [],
  },
});

const writes = (text: string, base = mulch) => ({
  ...writing("references/notes.md", text),
  checksum: base.checksum,
});

test(
  "a skill opens its main file and lists the others, which open in turn",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, follow, address, filesRead } = yield* openSkills(skill("mulch"), set, options);

      yield* play.expect(HtmlLocator.role("heading", { name: "mulch", level: 1 })).toExist();
      yield* play.expect(has("Your skills · Published in v2")).toExist();
      yield* play.expect(has("Spread it thickly.")).toExist();
      yield* play.expect(link("SKILL.md")).toHaveAttribute("aria-current", "true");

      yield* follow("scripts/spread.sh");
      assert.equal(address(), "/skills/set/mulch?file=scripts%2Fspread.sh");
      yield* play.expect(has("echo spread\n")).toExist();
      yield* play
        .expect(has("Executable").pipe(Locator.inside(region("scripts/spread.sh"))))
        .toExist();
      yield* play.expect(has("Spread it thickly.")).toBeAbsent();

      yield* play.change(HtmlLocator.role("combobox", { name: "File" }), "references/notes.md");
      assert.equal(address(), "/skills/set/mulch?file=references%2Fnotes.md");
      yield* play.expect(has("Use straw.")).toExist();
      assert.deepEqual(filesRead, [entry.checksum, script.checksum, notes.checksum]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an instruction file that isn't in the set offers to add it, and saving shows it",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, follow, address, edits } = yield* openSkills(skill("AGENTS.md"), set);

      yield* play.expect(has("AGENTS.md isn’t in the set")).toExist();
      yield* follow("Add AGENTS.md");
      const text = field("Text of AGENTS.md");
      yield* play.type(text, "Water in the morning.\n");
      yield* play.click(button("Save to draft"));

      assert.deepEqual(edits, [
        {
          name: "AGENTS.md",
          checksum: null,
          edit: {
            _tag: "ChangeFiles",
            write: [{ path: "AGENTS.md", contents: bytes("Water in the morning.\n") }],
            remove: [],
          },
        },
      ]);
      assert.equal(address(), "/skills/set/AGENTS.md");
      yield* play.expect(text).toBeAbsent();
      yield* play.expect(has("Instructions · Draft by you")).toExist();
      yield* play.expect(has("Water in the morning.")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a skill that doesn't exist says so and links back to the set",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openSkills(editor("weed"), set);
      assert(play.root.query(has("There’s no skill called weed")));
      yield* play.expect(link("Browse set")).toHaveAttribute("href", "/skills");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a file the skill doesn't have says so and links to the skill, instead of opening another",
  testEffect(() =>
    Effect.gen(function* () {
      for (const route of [skill("mulch", { file: "nope.md" }), editor("mulch", "nope.md")]) {
        const { play } = yield* openSkills(route, set);
        assert(play.root.query(has("mulch has no file called nope.md")));
        yield* play.expect(link("Open mulch")).toHaveAttribute("href", "/skills/set/mulch");
        yield* play.expect(HtmlLocator.role("textbox")).toBeAbsent();
        yield* play.expect(has("Spread it thickly.")).toBeAbsent();
      }
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a picture can't be edited, but a text file beside it can",
  testEffect(() =>
    Effect.gen(function* () {
      const diagram = skillFile("diagram.svg", "<svg xmlns='http://www.w3.org/2000/svg'/>");
      const drawn = setOf([versionOf(1, [skillItem("mulch", [entry, notes, diagram])])]);
      const { play, visit } = yield* openSkills(skill("mulch", { file: "diagram.svg" }), drawn);

      assert(play.root.query(region("diagram.svg")));
      yield* play.expect(link("Edit")).toBeAbsent();
      yield* visit("/skills/set/mulch?file=references%2Fnotes.md");
      yield* play
        .expect(link("Edit"))
        .toHaveAttribute("href", "/skills/set/mulch/edit/references/notes.md");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "saving an edit sends the new text against the version it was based on, then shows it",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, follow, address, edits, hold, release } = yield* openSkills(
        skill("mulch", { file: "references/notes.md" }),
        set,
      );

      yield* follow("Edit");
      assert.equal(address(), "/skills/set/mulch/edit/references/notes.md");
      yield* play.expect(notesText).toHaveValue("Use straw.\n");
      yield* play.expect(button("Save to draft")).toHaveAttribute("aria-disabled", "true");
      yield* play.type(notesText, "Use bark.\n");
      yield* hold("ReadSkills", "EditSkillsDraft");
      yield* play.click(button("Save to draft"));
      assert.deepEqual(edits, [writes("Use bark.\n")]);
      yield* play.expect(notesText).toHaveValue("Use bark.\n");
      yield* release;

      assert.equal(address(), "/skills/set/mulch?file=references%2Fnotes.md");
      yield* play.expect(has("Your skills · Draft by you")).toExist();
      yield* play.expect(has("Use bark.")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a draft that changed elsewhere keeps the typed text, which can replace the newer file",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, change, edits, current, address } = yield* openSkills(editing, set);
      yield* play.type(notesText, "Use bark.\n");
      yield* change((latest) => editedSet(latest, writing("references/notes.md", "Use leaves.\n")));
      yield* play.expect(has("This file changed in the draft after you opened it.")).toExist();

      yield* play.click(button("Save to draft"));
      assert.deepEqual(edits, []);
      yield* play.expect(notesText).toHaveValue("Use bark.\n");

      const latest = (yield* current).draft[0]?.item;
      assert(latest);
      yield* play.click(button("Replace it with mine"));
      assert.deepEqual(edits, [writes("Use bark.\n", latest)]);
      assert.equal(address(), "/skills/set/mulch?file=references%2Fnotes.md");
      yield* play.expect(has("Use bark.")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "the newer text can be opened instead, after agreeing to lose what was typed",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, change, edits } = yield* openSkills(editing, set);
      yield* play.type(notesText, "Use bark.\n");
      yield* change((latest) => editedSet(latest, writing("references/notes.md", "Use leaves.\n")));
      yield* play.click(button("Open the newer text"));
      yield* play.expect(dialog("Discard unsaved edits?")).toExist();
      yield* play.click(inDialog("Keep editing"));
      yield* play.expect(notesText).toHaveValue("Use bark.\n");

      yield* play.click(button("Open the newer text"));
      yield* play.click(inDialog("Discard edits"));
      yield* play.expect(notesText).toHaveValue("Use leaves.\n");
      yield* play.expect(button("Replace it with mine")).toBeAbsent();
      assert.deepEqual(edits, []);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "the newer text can be opened when the earlier version wasn't text",
  testEffect(() =>
    Effect.gen(function* () {
      const binary = skillFile("references/notes.md", "\0\0");
      const unread = setOf([versionOf(1, [skillItem("mulch", [entry, binary, script])])]);
      const { play, change } = yield* openSkills(editing, unread);
      const refusal = has("This file can’t be edited here.");
      assert(play.root.query(refusal));

      yield* change((latest) => editedSet(latest, writing("references/notes.md", "Use leaves.\n")));
      yield* play.click(button("Open the newer text"));
      yield* play.expect(notesText).toHaveValue("Use leaves.\n");
      yield* play.expect(refusal).toBeAbsent();
      assert.equal(play.root.query(dialog("Discard unsaved edits?")), undefined);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "another file changing in the draft doesn't get in the way of a save",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, change, edits, current } = yield* openSkills(editing, set);
      yield* play.type(notesText, "Use bark.\n");
      yield* change((latest) => editedSet(latest, writing("SKILL.md", skillText("mulch", "New."))));
      yield* play.expect(notesText).toHaveValue("Use bark.\n");
      const latest = (yield* current).draft[0]?.item;
      assert(latest);
      yield* play.click(button("Save to draft"));
      assert.deepEqual(edits, [writes("Use bark.\n", latest)]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a file removed elsewhere while it's being edited keeps the typed text and can be added back",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, change, current } = yield* openSkills(editing, set);
      yield* play.type(notesText, "Use bark.\n");
      yield* change((latest) =>
        editedSet(latest, {
          name: "mulch",
          edit: { _tag: "ChangeFiles", write: [], remove: ["references/notes.md"] },
        }),
      );
      yield* play.expect(notesText).toHaveValue("Use bark.\n");
      yield* play
        .expect(has("This file was removed from the draft after you opened it."))
        .toExist();
      yield* play.click(button("Add it back"));

      const saved = (yield* current).draft[0]?.item?.files;
      assert(saved?.some(({ path }) => path === "references/notes.md"));
      yield* play.expect(has("Use bark.")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a skill removed elsewhere while it's being edited keeps the typed text, and is kept in the set before it's saved",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, change, edits, current } = yield* openSkills(editing, set);
      yield* play.type(notesText, "Use bark.\n");
      yield* change((latest) => editedSet(latest, { name: "mulch", edit: { _tag: "RemoveItem" } }));
      assert.equal(HtmlLocator.value(play.root.get(notesText)), "Use bark.\n");
      yield* play
        .expect(
          has(
            "This skill was removed in the draft after you opened it. Keep it in the set to save your edits.",
          ),
        )
        .toExist();
      yield* play.expect(button("Add it back")).toBeAbsent();

      yield* play.click(button("Keep it in the set"));
      assert.deepEqual(edits, [{ name: "mulch", checksum: null, edit: { _tag: "DiscardChange" } }]);
      yield* play.expect(notesText).toHaveValue("Use bark.\n");
      yield* play.expect(button("Keep it in the set")).toBeAbsent();

      yield* play.click(button("Save to draft"));
      assert.deepEqual(edits[1], writes("Use bark.\n"));
      assert.deepEqual(
        (yield* current).draft[0]?.item?.files.map(({ path }) => path),
        mulch.files.map(({ path }) => path),
      );
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "leaving with unsaved edits asks first, and a refused save keeps them",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, visit, follow, back, address, refuse } = yield* openSkills(
        skill("mulch", { file: "references/notes.md" }),
        set,
      );

      yield* follow("Edit");
      assert.equal(play.root.get(notesText).attrs?.["data-unsaved"], undefined);
      yield* play.type(notesText, "Use bark.\n");
      yield* play.expect(notesText).toHaveAttribute("data-unsaved", "");
      yield* back;
      assert.equal(address(), "/skills/set/mulch/edit/references/notes.md");
      yield* play.click(inDialog("Keep editing"));
      yield* play.expect(notesText).toHaveValue("Use bark.\n");

      refuse("EditSkillsDraft", new InvalidAction({ reason: "mulch can be up to 16 MiB." }));
      yield* play.keydown(notesText, "s", { ctrl: true });
      yield* play.expect(HtmlLocator.role("alert")).toHaveText("mulch can be up to 16 MiB.");

      yield* visit("/skills");
      assert.equal(address(), "/skills/set/mulch/edit/references/notes.md");
      yield* play.click(inDialog("Keep editing"));
      yield* play.expect(notesText).toHaveValue("Use bark.\n");

      yield* play.click(button("Cancel"));
      yield* play.click(inDialog("Discard edits"));
      assert.equal(address(), "/skills/set/mulch?file=references%2Fnotes.md");
      yield* play.expect(has("Use straw.")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "adding a file checks its path, sends it, and opens an empty one to write",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, edits, address, hold, release } = yield* openSkills(skill("mulch"), set);
      const path = field("Path in the skill");

      yield* play.click(button("More for mulch"));
      yield* play.click(button("Add file…"));
      yield* play.type(path, "Scripts/Spread.sh");
      yield* play.submit(path);
      yield* play.expect(has("There’s already a file at this path.")).toExist();
      yield* play.type(path, "../outside.sh");
      yield* play.submit(path);
      yield* play.expect(has("Use a path inside the skill, such as scripts/check.sh.")).toExist();

      yield* play.type(path, "scripts/rake.sh");
      yield* play.click(HtmlLocator.role("checkbox", { name: /^Agents can run this file/u }));
      yield* hold("ReadSkills", "EditSkillsDraft");
      yield* play.submit(path);
      assert.deepEqual(edits, [
        {
          name: "mulch",
          checksum: mulch.checksum,
          edit: {
            _tag: "ChangeFiles",
            write: [{ path: "scripts/rake.sh", contents: new Uint8Array(), executable: true }],
            remove: [],
          },
        },
      ]);
      yield* play.expect(field("Text of SKILL.md")).toBeAbsent();
      yield* release;
      assert.equal(address(), "/skills/set/mulch/edit/scripts/rake.sh");
      yield* play.expect(field("Text of scripts/rake.sh")).toHaveValue("");
      yield* play.expect(button("Replace it with mine")).toBeAbsent();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a chosen file fills in the path and is edits as it is",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, edits, address } = yield* openSkills(skill("mulch"), set);
      yield* play.click(button("More for mulch"));
      yield* play.click(button("Add file…"));
      yield* play.change(HtmlLocator.label("Choose a file"), {
        files: [new File([new Uint8Array(1024 * 1024 + 1)], "beds.zip")],
      });
      yield* play
        .expect(HtmlLocator.role("alert"))
        .toHaveText(/beds\.zip is too large\. Files added here can be up to 1 MB\./u);

      yield* play.change(HtmlLocator.label("Choose a file"), {
        files: [new File(["Beds\n"], "beds.txt")],
      });
      yield* play.expect(field("Path in the skill")).toHaveValue("beds.txt");
      yield* play.submit(field("Path in the skill"));
      yield* TestHost.settle;
      assert.match(edits[0]?.edit, {
        write: [{ path: "beds.txt", contents: bytes("Beds\n") }],
      });
      assert.equal(address(), "/skills/set/mulch?file=beds.txt");
      yield* play.expect(has("Beds\n")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "removing a file asks first, then shows the main file",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, visit, edits, address } = yield* openSkills(skill("mulch"), set);
      yield* play.click(button("More for mulch"));
      yield* play.expect(button("Remove this file…")).toBeAbsent();
      yield* visit("/skills/set/mulch?file=references%2Fnotes.md");

      if (!play.root.query(button("Remove this file…"))) {
        yield* play.click(button("More for mulch"));
      }

      yield* play.click(button("Remove this file…"));
      const question = dialog("Remove references/notes.md from mulch?");
      yield* play.click(inDialog("Cancel"));
      yield* play.expect(question).toBeAbsent();
      assert.deepEqual(edits, []);

      yield* play.click(button("More for mulch"));
      yield* play.click(button("Remove this file…"));
      yield* play.click(inDialog("Remove file"));
      assert.deepEqual(edits, [
        {
          name: "mulch",
          checksum: mulch.checksum,
          edit: { _tag: "ChangeFiles", write: [], remove: ["references/notes.md"] },
        },
      ]);
      assert.equal(address(), "/skills/set/mulch");
      yield* play.expect(question).toBeAbsent();
      yield* play.expect(link("references/notes.md")).toBeAbsent();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "the file to remove stays the one the question named when another file opens",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, visit, edits } = yield* openSkills(
        skill("mulch", { file: "references/notes.md" }),
        set,
      );

      yield* play.click(button("More for mulch"));
      yield* play.click(button("Remove this file…"));
      yield* visit("/skills/set/mulch?file=scripts%2Fspread.sh");
      yield* play.expect(region("scripts/spread.sh")).toExist();
      yield* play.expect(dialog("Remove references/notes.md from mulch?")).toExist();
      yield* play.click(inDialog("Remove file"));

      assert.deepEqual(edits, [
        {
          name: "mulch",
          checksum: mulch.checksum,
          edit: { _tag: "ChangeFiles", write: [], remove: ["references/notes.md"] },
        },
      ]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "removing a published skill asks first, then offers to keep it in the set",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, edits, current, address } = yield* openSkills(skill("mulch"), set);
      yield* play.click(button("More for mulch"));
      yield* play.click(button("Remove from the set…"));
      yield* play.expect(dialog("Remove mulch from the set?")).toExist();
      yield* play.expect(has("It’s removed in the draft. Once you publish")).toExist();
      assert.deepEqual(edits, []);
      yield* play.click(inDialog("Remove from the set"));

      assert.equal(address(), "/skills/set/mulch");
      yield* play.expect(has("Your skills · Removed in the draft")).toExist();
      yield* play.expect(link("Edit")).toBeAbsent();
      yield* play.expect(has("Spread it thickly.")).toExist();

      yield* play.click(button("Keep it in the set"));
      yield* play.expect(has("Keep mulch in the set?")).toExist();
      yield* play.click(inDialog("Keep in the set"));
      assert.deepEqual(edits, [
        { name: "mulch", checksum: mulch.checksum, edit: { _tag: "RemoveItem" } },
        { name: "mulch", checksum: null, edit: { _tag: "DiscardChange" } },
      ]);
      assert.deepEqual((yield* current).draft, []);
      yield* play.expect(has("Your skills · Published in v2")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "discarding or removing a skill that was never published returns to the set",
  testEffect(() =>
    Effect.gen(function* () {
      for (const [action, confirm] of [
        ["Discard draft changes…", "Discard changes"],
        ["Remove from the set…", "Remove from the set"],
      ] as const) {
        const sow = skillItem("sow");

        const { play, address, current } = yield* openSkills(skill("sow"), {
          ...set,
          draft: [draftOf("sow", sow)],
        });

        yield* play.click(button("More for sow"));
        yield* play.click(button(action));
        yield* play
          .expect(has("sow has never been published, so it’s deleted now. You can’t get it back."))
          .toExist();
        yield* play.click(inDialog(confirm));
        assert.deepEqual((yield* current).draft, []);
        assert.equal(address(), "/skills", action);
        yield* play.expect(region("Your skills")).toExist();
      }
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "discarding a draft that added the open file goes back to the skill's main file",
  testEffect(() =>
    Effect.gen(function* () {
      const added = editedSet(set, writing("references/beds.md", "Raised beds.\n"));

      const { play, address } = yield* openSkills(
        skill("mulch", { file: "references/beds.md" }),
        added,
      );

      yield* play.expect(has("Raised beds.")).toExist();
      yield* play.click(button("More for mulch"));
      yield* play.click(button("Remove this file…"));
      yield* play.expect(has("This file has never been published, so it’s deleted now.")).toExist();
      yield* play.click(inDialog("Cancel"));
      yield* play.click(button("More for mulch"));
      yield* play.click(button("Remove from the set…"));
      yield* play
        .expect(
          has("Your unpublished edits to mulch are deleted now, and you can’t get them back."),
        )
        .toExist();
      yield* play.click(inDialog("Cancel"));
      yield* play.click(button("More for mulch"));
      yield* play.click(button("Discard draft changes…"));
      yield* play
        .expect(
          has("Your unpublished edits to mulch are deleted now, and you can’t get them back."),
        )
        .toExist();
      yield* play.click(inDialog("Discard changes"));
      assert.equal(address(), "/skills/set/mulch");
      yield* play.expect(has("Spread it thickly.")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an older version of a skill removed in the draft doesn't offer to keep it",
  testEffect(() =>
    Effect.gen(function* () {
      const removed = editedSet(set, { name: "mulch", edit: { _tag: "RemoveItem" } });
      const latest = yield* openSkills(skill("mulch"), removed, options);
      yield* latest.play.expect(button("Keep it in the set")).toExist();

      const old = yield* openSkills(skill("mulch", { version: 1 }), removed, options);
      yield* old.play.expect(has("Spread it thinly.")).toExist();
      assert.equal(old.play.root.query(button("Keep it in the set")), undefined);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a change made elsewhere stops a removal and says so",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hold, change, current } = yield* openSkills(skill("mulch"), set);
      yield* play.click(button("More for mulch"));
      yield* play.click(button("Remove from the set…"));
      yield* hold("ReadSkills");
      yield* change((latest) => editedSet(latest, writing("SKILL.md", skillText("mulch", "New."))));
      yield* play.click(inDialog("Remove from the set"));
      yield* play
        .expect(HtmlLocator.role("alert"))
        .toHaveText(
          "This changed after you opened it, so nothing was changed. Close this and check it, then try again.",
        );
      yield* play.expect(inDialog("Remove from the set")).toHaveAttribute("aria-disabled", "true");
      assert((yield* current).draft[0]?.item);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an older version is read-only, links to the latest and to what it changed",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, follow, address } = yield* openSkills(skill("mulch"), set, options);
      const versions = Locator.inside(region("Versions"));
      yield* play
        .expect(link(/^v2/u).pipe(versions))
        .toHaveAttribute("href", "/skills/set/mulch?version=2");

      const { play: old, follow: followOld } = yield* openSkills(
        skill("mulch", { version: 1 }),
        set,
        options,
      );

      yield* old.expect(has("You’re reading mulch as it was in version 1.")).toExist();
      yield* old.expect(has("Spread it thinly.")).toExist();

      for (const action of [link("Edit"), button("More for mulch"), link("Publish…")]) {
        yield* old.expect(action).toBeAbsent();
      }

      yield* old.expect(link("What changed in v1")).toHaveAttribute("href", "/skills/versions/1");
      yield* followOld("Open the latest");
      yield* old.expect(has("Spread it thickly.")).toExist();
      yield* follow(/^SKILL\.md/u);
      assert.equal(address(), "/skills/set/mulch?file=SKILL.md");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a version the skill wasn't in, or that can't load, says so",
  testEffect(() =>
    Effect.gen(function* () {
      const sow = { ...set, draft: [draftOf("sow", skillItem("sow"))] };
      const { play } = yield* openSkills(skill("sow", { version: 1 }), sow, options);
      assert(play.root.query(has("sow isn’t in version 1")));
      yield* play.expect(link("Open the latest")).toHaveAttribute("href", "/skills/set/sow");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "instructions are one file, so files can't be added or removed",
  testEffect(() =>
    Effect.gen(function* () {
      const agents = instructions("AGENTS.md", "Water\u200B daily.\n");
      const { play } = yield* openSkills(skill("AGENTS.md"), setOf([versionOf(1, [agents])]));
      yield* play.expect(has("Codex and other agents")).toExist();
      yield* play.click(button("More for AGENTS.md"));
      assert(play.root.query(button("Remove from the set…")));
      yield* play.expect(button("Add file…")).toBeAbsent();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
