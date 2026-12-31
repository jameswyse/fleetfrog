import { Effect, Ref } from "effect";
import { TestClock } from "effect/testing";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { testEffect } from "@fleetfrog/testing/effectTest";

import {
  archivedByAgent,
  itemId,
  savedFile,
  savedItem,
  testLibraryHub,
  withVersion,
} from "../testLibrary.ts";
import { openPage } from "../testLibraryPage.ts";
import { findDraft, keepDraft, newDraftKey } from "./drafts.ts";
import { folderDraft } from "./KeptDraft.ts";
import { rememberDrafts } from "./testDrafts.ts";

const item = itemId(1);
const button = (name: string | RegExp) => HtmlLocator.role("button", { name });
const task = (name: string) => HtmlLocator.role("checkbox", { name });
const editor = Locator.attr("aria-label", "Text of report.md");
const latest = AppRoute.LibraryItem({ params: { item } });
const newestAddress = (version: number) => `/library-files/${item}/${version}/report.md`;

const savedMeanwhile =
  "Version 3 was saved while you were editing. Saving combines separate edits. You choose between changes to the same lines.";

const choice = (name: string) => HtmlLocator.role("radio", { name });

const keepMine = Effect.fnUntraced(function* (play: Play) {
  yield* play.change(choice("Your draft"), { checked: true });
  yield* play.click(button("Save version"));
  yield* TestHost.settle;
});

const unreachable = "Couldn’t reach your hub to save this. Check your connection and try again.";

const report = savedItem(1, {
  title: "Pump report",
  kind: "document",
  files: [savedFile("report.md"), savedFile("charts/flow.png")],
  versions: 2,
});

const chores = "# Chores\n\n- [ ] Prime the pump\n- [ ] Order a hose\n";

const openReport = Effect.fnUntraced(function* (
  text: string,
  options: Pick<NonNullable<Parameters<typeof openPage>[1]>, "unanswered"> = {},
) {
  const kept = yield* rememberDrafts;
  const page = yield* openPage(latest, { items: [report], text, ...options });

  const saveElsewhere = Effect.fnUntraced(function* (later: string) {
    const [current] = yield* Ref.get(page.hub.items);
    assert(current);
    const version = current.versions[0].version + 1;
    page.hub.texts.set(newestAddress(version), later);
    const digit = String(version);

    yield* page.change([
      withVersion(current, [
        savedFile("report.md", later.length, digit),
        savedFile("charts/flow.png"),
      ]),
    ]);
  });

  return {
    ...page,
    kept,
    saveElsewhere,
    newest: (version: number) => page.hub.texts.get(newestAddress(version)),
  };
});

type Play = Effect.Success<ReturnType<typeof openReport>>["play"];

const discard = Effect.fnUntraced(function* (play: Play) {
  yield* play.click(button("Discard changes"));
  yield* play.click(
    button("Discard changes").pipe(
      Locator.inside(HtmlLocator.role("dialog", { name: "Discard changes" })),
    ),
  );
  yield* TestHost.settle;
});

const afterAMoment = TestClock.adjust("2 seconds").pipe(Effect.andThen(TestHost.settle));

test(
  "Find steps through literal matches in the draft without changing the text",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub } = yield* openReport(chores);
      yield* play.click(button("Edit"));
      yield* TestHost.settle;
      yield* play.type(editor, "A.b a.b acb");
      yield* play.click(button("Find"));
      const search = Locator.attr("aria-label", "Find in file");
      yield* play.type(search, "a.b");
      yield* play.expect(Locator.text("2 matches")).toExist();
      yield* play.keydown(search, "Enter");
      yield* play.expect(Locator.text("1 of 2")).toExist();
      yield* play.click(button("Previous match"));
      yield* play.expect(Locator.text("2 of 2")).toExist();
      yield* play.keydown(search, "Escape");
      yield* play.expect(search).toHaveCount(0);
      yield* play.click(button("Find"));
      yield* play.type(search, "a".repeat(100_000));
      yield* play.expect(Locator.text("No matches")).toExist();
      yield* play.click(button("Close find"));
      yield* play.expect(editor).toHaveValue("A.b a.b acb");
      assert.deepEqual(hub.saves, []);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "front matter stays intact when ticking a task and opening the source",
  testEffect(() =>
    Effect.gen(function* () {
      const header =
        "---\r\ntitle: 'Pump: report'\r\ntags: [orchard, water]\r\nnotes: |\r\n  - [ ] Prime the pump\r\n---\r\n";

      const { play, newest } = yield* openReport(header + chores);
      yield* play.expect(Locator.attr("aria-label", "Document properties")).toExist();
      yield* play.expect(Locator.text("Pump: report")).toExist();
      yield* play.expect(Locator.text("orchard, water")).toExist();
      yield* play.click(button("Edit"));
      yield* TestHost.settle;
      yield* play.expect(editor).toHaveValue((header + chores).replaceAll("\r\n", "\n"));
      yield* play.click(button("Close editor"));
      yield* TestHost.settle;
      yield* play.change(task("Prime the pump"), { checked: true });
      yield* afterAMoment;
      const updated = header + chores.replace("[ ]", "[x]");
      assert.equal(newest(3), updated);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "nested properties keep their indentation and aliases stay literal",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openReport(
        "---\narea: &site Orchard\nlocation: *site\nowner:\n  name: Sam\n  team: Green\n...\n" +
          chores,
      );

      yield* play.expect(Locator.text("*site")).toExist();
      yield* play.expect(Locator.text("name: Sam\nteam: Green")).toExist();
      assert(play.root.get(task("Prime the pump")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a queued task never moves into the properties when another edit breaks the header",
  testEffect(() =>
    Effect.gen(function* () {
      const notes = "---\nnotes: |\n\n  - [ ] Prime the pump\n\n";
      const { play, saveElsewhere, hub } = yield* openReport(notes + "---\n" + chores);
      yield* play.change(task("Prime the pump"), { checked: true });
      yield* saveElsewhere(notes + "bad: [\n---\n# Chores\n");
      yield* afterAMoment;
      assert.deepEqual(hub.saves, []);
      yield* play.expect(Locator.text("wasn’t ticked")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a new malformed header cannot capture a task removed from ordinary Markdown",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, saveElsewhere, hub } = yield* openReport(chores);
      yield* play.change(task("Prime the pump"), { checked: true });
      yield* saveElsewhere("---\nnotes: |\n\n  - [ ] Prime the pump\n\nbad: [\n---\n# Chores\n");
      yield* afterAMoment;
      assert.deepEqual(hub.saves, []);
      yield* play.expect(Locator.text("wasn’t ticked")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a new properties table leaves a queued task in the body intact",
  testEffect(() =>
    Effect.gen(function* () {
      const header = "---\ntags: ['[]']\n---\n";
      const { play, saveElsewhere, newest } = yield* openReport(chores);
      yield* play.change(task("Prime the pump"), { checked: true });
      yield* saveElsewhere(header + chores);
      yield* afterAMoment;
      assert.equal(newest(4), header + chores.replace("[ ]", "[x]"));
      yield* play.expect(Locator.text("'[]'")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a commented YAML end marker leaves the following heading and rule in the document",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openReport(
        "---\nlocations: ['Brisbane, AU', 'Sydney, AU']\ntags: []\n... # end\n# Findings\n\n---\nBody",
      );

      assert(play.root.get(HtmlLocator.role("heading", { name: "Findings" })));
      yield* play.expect(Locator.text("[]")).toExist();
      yield* play.expect(Locator.text("'Brisbane, AU', 'Sydney, AU'")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an unresolved YAML alias leaves the header in the document",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openReport("---\nowner: {name: *unknown}\n---\n\n# Body");
      yield* play.expect(Locator.attr("aria-label", "Document properties")).toHaveCount(0);
      assert(play.root.get(Locator.text("*unknown")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "thematic breaks around prose stay in the document",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openReport("---\nA paragraph.\n---\n\nMore text.");
      yield* play.expect(Locator.attr("aria-label", "Document properties")).toHaveCount(0);
      assert(play.root.get(Locator.text("A paragraph.")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "tasks ticked close together become one version that keeps the item's other files",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, newest } = yield* openReport(chores);
      yield* play.change(task("Prime the pump"), { checked: true });
      yield* TestClock.adjust("1 second");
      yield* play.change(task("Order a hose"), { checked: true });
      yield* TestClock.adjust("1 second");
      yield* TestHost.settle;
      assert.deepEqual(hub.saves, []);
      yield* play.expect(task("Order a hose")).toBeChecked();

      yield* afterAMoment;
      assert.equal(hub.saves.length, 1);
      assert.equal(newest(3), "# Chores\n\n- [x] Prime the pump\n- [x] Order a hose\n");
      const [saved] = yield* Ref.get(hub.items);
      assert.deepEqual(
        saved?.files.map(({ path }) => path),
        ["report.md", "charts/flow.png"],
      );

      yield* play.expect(task("Prime the pump")).toBeChecked();
      yield* play.expect(button(/^Updated by you/u)).toHaveCount(0);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a tick joins a version saved a moment earlier instead of replacing it",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, saveElsewhere, newest } = yield* openReport(chores);
      yield* play.change(task("Order a hose"), { checked: true });
      yield* saveElsewhere("- [ ] Call the plumber\n- [ ] Prime the pump\n- [ ] Order a hose\n");
      yield* play.expect(task("Order a hose")).toBeChecked();
      yield* afterAMoment;
      assert.equal(newest(4), "- [ ] Call the plumber\n- [ ] Prime the pump\n- [x] Order a hose\n");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a tick that can't be saved stays on the page and can be tried again",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, newest } = yield* openReport(chores);
      yield* Ref.set(hub.failing, ["report.md"]);
      yield* play.change(task("Prime the pump"), { checked: true });
      yield* TestClock.adjust("5 minutes");
      yield* TestHost.settle;
      yield* play.expect(Locator.text(unreachable)).toExist();
      yield* play.expect(task("Prime the pump")).toBeChecked();

      yield* Ref.set(hub.failing, []);
      yield* play.click(button("Try again"));
      yield* afterAMoment;
      assert.equal(newest(3), "# Chores\n\n- [x] Prime the pump\n- [ ] Order a hose\n");
      yield* play.expect(Locator.text(unreachable)).toHaveCount(0);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an archived item and an exact version offer neither editing nor ticking",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, change, visit } = yield* openReport(chores);
      yield* play.expect(button("Edit")).toExist();

      yield* visit(AppRoute.print(AppRoute.LibraryVersion({ params: { item, version: 2 } })));
      yield* play.expect(button("Edit")).toHaveCount(0);
      yield* play.expect(task("Prime the pump")).toHaveCount(0);

      yield* Ref.set(hub.archives, [archivedByAgent(item)]);
      yield* visit(AppRoute.print(latest));
      yield* change([report]);
      yield* play.expect(Locator.text("Order a hose")).toExist();
      assert(!play.root.query(button("Edit")));
      assert(!play.root.query(task("Prime the pump")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a change to a companion file leaves the draft alone and is kept on save",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, change } = yield* openReport("First report.");
      yield* play.click(button("Edit"));
      yield* TestHost.settle;
      yield* play.type(editor, "My revision.");
      const revised = savedFile("charts/flow.png", 2400, "3");
      yield* change([withVersion(report, [savedFile("report.md"), revised])]);

      yield* play
        .expect(Locator.text("Other files changed in version 3. Saving keeps those changes."))
        .toExist();
      yield* play.expect(editor).toHaveValue("My revision.");
      yield* play.click(button("Save"));
      yield* TestHost.settle;
      assert.equal((yield* Ref.get(hub.items))[0]?.files[1]?.sha256, revised.sha256);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a new version can change both the edited file and its companions",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, change, hub } = yield* openReport("First report.");
      yield* play.click(button("Edit"));
      yield* TestHost.settle;
      yield* play.type(editor, "My revision.");
      yield* change([
        withVersion(report, [
          savedFile("report.md", 120, "3"),
          savedFile("charts/flow.png", 2400, "3"),
        ]),
      ]);
      yield* play.expect(Locator.text("Other files also changed")).toExist();
      yield* play.expect(editor).toHaveValue("My revision.");
      assert.deepEqual(hub.saves, []);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "overlapping edits wait for a choice and keep the other version in history",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, saveElsewhere, newest, kept } = yield* openReport("Lift by hand.\n");
      yield* play.click(button("Edit"));
      yield* TestHost.settle;
      yield* play.type(editor, "Lift with two people.\n");

      yield* saveElsewhere("Lift with a hoist.\n");
      yield* play.expect(Locator.text(savedMeanwhile)).toExist();
      yield* play.expect(editor).toHaveValue("Lift with two people.\n");
      assert.deepEqual(hub.saves, []);

      yield* play.click(button("Save"));
      yield* TestHost.settle;
      assert.equal(kept.size, 1);
      assert.deepEqual(hub.saves, []);
      yield* play.expect(Locator.text("Lift with a hoist.")).toExist();
      yield* keepMine(play);
      assert.equal(newest(3), "Lift with a hoist.\n");
      assert.equal(newest(4), "Lift with two people.\n");
      assert.equal(kept.size, 0);
      yield* play.expect(editor).toHaveCount(0);
      yield* play.expect(Locator.text("Lift with two people.")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "saving combines independent edits after reopening the stored draft",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, visit, newest, kept, saveElsewhere } =
        yield* openReport("One\nTwo\nThree");

      yield* play.click(button("Edit"));
      yield* TestHost.settle;
      yield* play.type(editor, "First\nTwo\nThree");
      yield* Ref.set(hub.failing, ["report.md"]);
      yield* play.click(button("Save"));
      yield* TestClock.adjust("10 minutes");
      yield* TestHost.settle;
      yield* Ref.set(hub.failing, []);
      yield* visit("/library");
      yield* saveElsewhere("One\nSecond\nThree");
      yield* visit(AppRoute.print(latest));
      yield* play.click(button("Continue editing"));
      yield* TestHost.settle;
      yield* play.click(button("Save"));
      yield* TestHost.settle;
      assert.equal(newest(4), "First\nSecond\nThree");
      assert.equal(kept.size, 0);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "saving a renamed draft combines it with edits made since the draft started",
  testEffect(() =>
    Effect.gen(function* () {
      yield* rememberDrafts;
      const id = itemId(7);
      const original = { ...savedFile("report.md"), id };
      const renamed = { ...savedFile("planting.md", 16, "3"), id };
      const draft = newDraftKey({ owner: "tester", item, path: "report.md", fileId: id });
      keepDraft(draft, {
        text: "First\nTwo\nThree",
        form: { marked: false, newline: "\n" },
        sha256: original.sha256,
        version: 2,
      });

      const { play, hub } = yield* openPage(latest, {
        items: [withVersion({ ...report, files: [original] }, [renamed])],
        text: (path) => (path === newestAddress(2) ? "One\nTwo\nThree" : "One\nSecond\nThree"),
      });

      yield* play.click(button("Continue editing"));
      yield* TestHost.settle;
      yield* play.click(button("Save"));
      yield* TestHost.settle;
      assert.equal(hub.texts.get(`/library-files/${item}/4/planting.md`), "First\nSecond\nThree");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a replacement at an old draft's path cannot inherit the original file's text",
  testEffect(() =>
    Effect.gen(function* () {
      const kept = yield* rememberDrafts;
      const original = { ...savedFile("report.md"), id: itemId(7) };
      const replacement = { ...savedFile("report.md", 5, "3"), id: itemId(8) };
      const draft = newDraftKey({ owner: "tester", item, path: "report.md" });
      keepDraft(draft, {
        text: "Private notes",
        form: { marked: false, newline: "\n" },
        sha256: original.sha256,
        version: 2,
      });
      const before = [...kept];

      const { play, hub } = yield* openPage(latest, {
        items: [
          withVersion({ ...report, files: [original] }, [
            replacement,
            { ...original, path: "planting.md" },
          ]),
        ],
        text: "Notes",
      });

      assert.equal(
        yield* folderDraft("tester", item, [replacement]).pipe(Effect.provide(hub.layer)),
        undefined,
      );
      yield* play.click(button("Edit"));
      yield* TestHost.settle;
      assert.deepEqual([...kept], before);
      yield* play.expect(editor).toHaveValue("Notes");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an older draft still resumes when its original file is at the same path",
  testEffect(() =>
    Effect.gen(function* () {
      yield* rememberDrafts;
      const original = { ...savedFile("report.md"), id: itemId(7) };
      keepDraft(newDraftKey({ owner: "tester", item, path: "report.md" }), {
        text: "Private notes",
        form: { marked: false, newline: "\n" },
        sha256: original.sha256,
        version: 2,
      });

      const { play } = yield* openPage(latest, {
        items: [withVersion({ ...report, files: [original] }, [original, savedFile("chart.png")])],
        text: "Notes",
      });

      yield* play.click(button("Continue editing"));
      yield* TestHost.settle;
      assert.equal(HtmlLocator.value(play.root.get(editor)), "Private notes");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an older draft without a version on a changed standalone file offers a choice before saving",
  testEffect(() =>
    Effect.gen(function* () {
      yield* rememberDrafts;
      const file = { ...savedFile("report.md", 6, "3"), id: item };
      keepDraft(newDraftKey({ owner: "tester", item, path: file.path }), {
        text: "My draft",
        form: { marked: false, newline: "\n" },
        sha256: "0".repeat(64),
      });

      const { play, hub } = yield* openPage(latest, {
        items: [
          savedItem(1, { title: "Pump report", kind: "document", versions: 2, files: [file] }),
        ],
        text: "Latest",
      });

      yield* play.click(button("Continue editing"));
      yield* TestHost.settle;
      yield* play.expect(editor).toHaveValue("My draft");
      yield* play.click(button("Save"));
      yield* TestHost.settle;
      assert.equal(hub.texts.get(newestAddress(3)), undefined);
      yield* play.expect(choice("Version 2")).toExist();
      yield* keepMine(play);
      assert.equal(hub.texts.get(newestAddress(3)), "My draft");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an unavailable starting version requires a choice between the whole draft and the latest text",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, kept, visit, newest } = yield* openReport("Latest\n");
      const key = newDraftKey({ owner: "tester", item, path: "report.md" });

      keepDraft(key, {
        text: "My draft\n",
        form: { marked: false, newline: "\n" },
        sha256: "unavailable",
        version: 1,
      });
      yield* visit("/library");
      yield* visit(AppRoute.print(latest));
      yield* play.click(button("Continue editing"));
      yield* TestHost.settle;
      yield* play.click(button("Save"));
      yield* TestHost.settle;
      assert.equal(newest(3), undefined);
      yield* play.expect(choice("Version 2")).toExist();
      yield* keepMine(play);
      assert.equal(newest(3), "My draft\n");
      assert.equal(kept.size, 0);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a newer save invalidates the choices without discarding the draft",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, newest, saveElsewhere, kept } = yield* openReport("One\nTwo\nThree");
      yield* play.click(button("Edit"));
      yield* TestHost.settle;
      yield* play.type(editor, "A\nTwo\nC");
      yield* saveElsewhere("1\nTwo\n3");
      yield* play.click(button("Save"));
      yield* TestHost.settle;
      yield* play.change(choice("Your draft"), { checked: true });
      yield* play.click(button("Next change"));
      yield* play.change(choice("Version 3"), { checked: true });
      hub.texts.set(newestAddress(4), "1\nTwo\n4");
      const [report3] = yield* Ref.get(hub.items);
      assert(report3);
      yield* Ref.set(hub.items, [withVersion(report3, [savedFile("report.md", 7, "4")])]);
      yield* play.click(button("Save version"));
      yield* TestHost.settle;
      yield* play.expect(editor).toHaveValue("A\nTwo\nC");
      assert.equal(kept.size, 1);
      assert.deepEqual(hub.saves, []);
      yield* play.click(button("Save"));
      yield* TestHost.settle;
      yield* play.change(choice("Your draft"), { checked: true });
      yield* play.click(button("Next change"));
      yield* play.change(choice("Version 4"), { checked: true });
      yield* play.click(button("Save version"));
      yield* TestHost.settle;
      assert.equal(newest(5), "A\nTwo\n4");
      assert.equal(kept.size, 0);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a version saved as Save is pressed stops the save until the person has seen it",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, newest } = yield* openReport("Lift by hand.\n");
      yield* play.click(button("Edit"));
      yield* TestHost.settle;
      yield* play.type(editor, "Lift with two people.\n");

      hub.texts.set(newestAddress(3), "Lift with a hoist.\n");
      yield* Ref.set(hub.items, [withVersion(report, [savedFile("report.md", 19, "3")])]);
      yield* play.click(button("Save"));
      yield* TestHost.settle;
      assert.deepEqual(hub.saves, []);
      yield* play.expect(Locator.text(savedMeanwhile)).toExist();

      yield* play.click(button("Save"));
      yield* TestHost.settle;
      yield* keepMine(play);
      assert.equal(newest(4), "Lift with two people.\n");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a save that loses its connection keeps the text and finishes as one version",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, newest } = yield* openReport("Lift by hand.\n");
      yield* play.click(button("Edit"));
      yield* TestHost.settle;
      yield* play.type(editor, "Lift with two people.\n");
      yield* Ref.set(hub.failing, ["report.md"]);
      yield* play.click(button("Save"));
      yield* TestClock.adjust("2 seconds");
      yield* TestHost.settle;
      yield* play.expect(editor).toHaveValue("Lift with two people.\n");

      yield* Ref.set(hub.failing, []);
      yield* Ref.set(hub.publishedMeanwhile, true);
      yield* TestClock.adjust("1 minute");
      yield* TestHost.settle;
      assert.equal(new Set(hub.saves.map(({ save }) => save)).size, 1);
      assert.match(hub.saves[0]?.to, { _tag: "Version", keepName: true });
      assert.equal(newest(3), "Lift with two people.\n");
      assert.equal(newest(4), undefined);
      yield* play.expect(editor).toHaveCount(0);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "text that wasn't saved is there when editing continues, and can be discarded",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, kept, visit } = yield* openReport("Lift by hand.\n");
      yield* play.click(button("Edit"));
      yield* TestHost.settle;
      yield* play.type(editor, "Lift with two people.\n");
      yield* Ref.set(hub.failing, ["report.md"]);
      yield* play.click(button("Save"));
      yield* TestClock.adjust("5 minutes");
      yield* TestHost.settle;
      yield* play.expect(Locator.text(unreachable)).toExist();

      yield* visit("/library");
      yield* visit(AppRoute.print(latest));
      yield* play.click(button("Continue editing"));
      yield* TestHost.settle;
      yield* play.expect(editor).toHaveValue("Lift with two people.\n");

      yield* discard(play);
      yield* play.expect(editor).toHaveValue("Lift by hand.\n");
      assert.equal(kept.size, 0);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a file ID takes priority over another draft left at the same path",
  testEffect(() =>
    Effect.gen(function* () {
      const kept = yield* rememberDrafts;
      const place = { owner: "tester", item, path: "report.md" };
      const file = { ...place, fileId: itemId(7) };
      const form = { marked: false, newline: "\n" };
      keepDraft(newDraftKey(place), { text: "Another file", sha256: "0", form });
      keepDraft(newDraftKey(file), { text: "My draft", sha256: "1", form });

      for (const [key, value] of kept) {
        if (value.includes("Another file")) {
          kept.set(key, value.replace(/"keptAt":\d+/u, '"keptAt":9999999999999'));
        }
      }

      assert.equal(findDraft(file)?.text, "My draft");
    }),
  ),
);

test(
  "a discarded draft stays discarded when the editor finishes loading",
  testEffect(() =>
    Effect.gen(function* () {
      const kept = yield* rememberDrafts;
      const file = savedFile("report.md");
      keepDraft(newDraftKey({ owner: "tester", item, path: file.path }), {
        text: "My draft",
        form: { marked: false, newline: "\n" },
        sha256: file.sha256,
        version: 2,
      });
      let discardWhileLoading = false;

      const { play } = yield* openPage(latest, {
        items: [report],
        text: () => {
          if (discardWhileLoading) {
            kept.clear();
          }

          return "Saved";
        },
      });

      discardWhileLoading = true;
      yield* play.click(button("Continue editing"));
      yield* TestHost.settle;
      assert.equal(kept.size, 0);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

for (const same of [true, false]) {
  test(
    `a draft without a version is ${same ? "offered for the same contents" : "kept but hidden for different contents"}`,
    testEffect(() =>
      Effect.gen(function* () {
        const kept = yield* rememberDrafts;
        const file = { ...savedFile("report.md"), id: itemId(7) };
        keepDraft(newDraftKey({ owner: "tester", item, path: file.path }), {
          text: "My draft",
          form: { marked: false, newline: "\n" },
          sha256: same ? file.sha256 : "1".repeat(64),
        });

        const { play, hub } = yield* openPage(latest, {
          items: [{ ...report, files: [file] }],
          text: "Saved",
        });

        assert.equal(
          yield* folderDraft("tester", item, [file]).pipe(Effect.provide(hub.layer)),
          same ? file.path : undefined,
        );
        yield* play.click(button(same ? "Continue editing" : "Edit"));
        yield* TestHost.settle;
        assert.equal(HtmlLocator.value(play.root.get(editor)), same ? "My draft" : "Saved");
        assert.equal(kept.size, 1);
      }).pipe(Effect.provide(TestHost.layer())),
    ),
  );
}

test(
  "a file with an ID can resume a draft saved by its path",
  testEffect(() =>
    Effect.gen(function* () {
      yield* rememberDrafts;
      const place = { owner: "tester", item, path: "report.md" };
      const form = { marked: false, newline: "\n" };
      const hub = yield* testLibraryHub();
      keepDraft(newDraftKey(place), { text: "First draft", sha256: "0".repeat(64), form });
      const file = { ...savedFile(place.path), id: itemId(7) };
      assert.equal(
        yield* folderDraft("tester", item, [file]).pipe(Effect.provide(hub.layer)),
        place.path,
      );
      assert.equal(findDraft({ ...place, fileId: file.id })?.text, "First draft");
    }),
  ),
);

test(
  "a kept folder finds a draft after renaming the file, even if another file reuses the old path",
  testEffect(() =>
    Effect.gen(function* () {
      yield* rememberDrafts;
      const original = { ...savedFile("report.md"), id: itemId(7) };
      const renamed = { ...original, path: "planting.md" };
      const replacement = { ...original, id: itemId(8) };

      const { play, hub, visit, change } = yield* openPage(latest, {
        items: [{ ...report, files: [original] }],
        text: "First",
      });

      yield* play.click(button("Edit"));
      yield* TestHost.settle;
      yield* play.type(editor, "Plant in March");
      yield* Ref.set(hub.failing, ["report.md"]);
      yield* play.click(button("Save"));
      yield* TestClock.adjust("5 minutes");
      yield* TestHost.settle;
      yield* play.expect(Locator.text(unreachable)).toExist();
      yield* visit("/library");
      const files = [replacement, renamed] as const;
      yield* change([withVersion(report, files)]);
      assert.equal(
        yield* folderDraft("tester", item, files).pipe(Effect.provide(hub.layer)),
        "planting.md",
      );
      yield* visit(
        AppRoute.LibraryItem.href({ params: { item }, search: { file: "planting.md" } }),
      );
      yield* play.click(button("Continue editing"));
      yield* TestHost.settle;
      yield* play
        .expect(Locator.attr("aria-label", "Text of planting.md"))
        .toHaveValue("Plant in March");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a file saved on Windows keeps its line endings",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, newest } = yield* openReport("\uFEFFLift\r\nby hand.\r\n");
      yield* play.click(button("Edit"));
      yield* TestHost.settle;
      yield* play.expect(editor).toHaveValue("Lift\nby hand.\n");
      yield* play.type(editor, "Lift\nwith two people.\n");
      yield* play.click(button("Save"));
      yield* TestHost.settle;
      assert.equal(newest(3), "\uFEFFLift\r\nwith two people.\r\n");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "text saved elsewhere while an upload has no connection stops the save and keeps what was typed",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, saveElsewhere, newest, kept } = yield* openReport("Lift by hand.\n");
      yield* play.click(button("Edit"));
      yield* TestHost.settle;
      yield* play.type(editor, "Lift with two people.\n");
      yield* Ref.set(hub.failing, ["report.md"]);
      yield* play.click(button("Save"));
      yield* TestClock.adjust("2 seconds");
      yield* saveElsewhere("Lift with a hoist.\n");
      yield* Ref.set(hub.failing, []);
      yield* TestClock.adjust("1 minute");
      yield* TestHost.settle;

      yield* play.expect(Locator.text(savedMeanwhile)).toExist();
      yield* play.expect(editor).toHaveValue("Lift with two people.\n");
      assert.equal(newest(4), undefined);
      assert.equal(kept.size, 1);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "nothing can be typed while the editor loads a newer version",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, saveElsewhere } = yield* openReport("Lift by hand.\n", {
        unanswered: "/3/report.md",
      });

      yield* play.click(button("Edit"));
      yield* TestHost.settle;
      yield* saveElsewhere("Lift with a hoist.\n");
      yield* play.click(button("Edit version 3"));
      yield* play.expect(editor).toHaveAttribute("readonly", "");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "when the latest file is too large the person can save the draft as a separate version",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, kept, change, newest } = yield* openReport("One\n");
      yield* play.click(button("Edit"));
      yield* TestHost.settle;
      yield* play.type(editor, "My draft\n");
      yield* change([withVersion(report, [savedFile("report.md", 5_000_000, "3")])]);
      yield* play.click(button("Save"));
      yield* TestHost.settle;
      assert.equal(kept.size, 1);
      assert.deepEqual(hub.saves, []);
      yield* play.click(button("Save draft separately"));
      yield* TestHost.settle;
      assert.equal(newest(4), "My draft\n");
      assert.equal(kept.size, 0);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a download that never finishes still offers to save the draft separately",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, kept, saveElsewhere, newest } = yield* openReport("One\n", {
        unanswered: "/3/report.md",
      });

      yield* play.click(button("Edit"));
      yield* TestHost.settle;
      yield* play.type(editor, "My draft\n");
      yield* saveElsewhere("Unavailable\n");
      yield* play.click(button("Save"));
      yield* TestClock.adjust("30 minutes");
      yield* TestHost.settle;
      assert.equal(kept.size, 1);
      assert.deepEqual(hub.saves, []);
      yield* play.click(button("Save draft separately"));
      yield* TestHost.settle;
      assert.equal(newest(4), "My draft\n");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a separate save stops if another version arrives before the page refreshes",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, kept, change } = yield* openReport("One\n");
      yield* play.click(button("Edit"));
      yield* TestHost.settle;
      yield* play.type(editor, "My draft\n");
      const large = withVersion(report, [savedFile("report.md", 5_000_000, "3")]);

      yield* change([large]);
      yield* play.click(button("Save"));
      yield* TestHost.settle;
      yield* Ref.set(hub.items, [withVersion(large, [savedFile("report.md", 4, "4")])]);
      yield* play.click(button("Save draft separately"));
      yield* TestHost.settle;
      yield* play.expect(editor).toHaveValue("My draft\n");
      yield* play.expect(button("Save draft separately")).toHaveCount(0);
      assert.equal(kept.size, 1);
      assert.deepEqual(hub.saves, []);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an automatic merge already present in the latest version finishes without a duplicate",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, kept, saveElsewhere } = yield* openReport("One\nTwo\n");
      yield* play.click(button("Edit"));
      yield* TestHost.settle;
      yield* play.type(editor, "First\nTwo\n");
      yield* saveElsewhere("First\nSecond\n");
      yield* play.click(button("Save"));
      yield* TestHost.settle;
      assert.deepEqual(hub.saves, []);
      yield* play.expect(editor).toHaveCount(0);
      assert.equal(kept.size, 0);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "typed text can still be reached when the newest file is too large to edit",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, kept, change, visit } = yield* openReport("Lift by hand.\n");
      yield* play.click(button("Edit"));
      yield* TestHost.settle;
      yield* play.type(editor, "Lift with two people.\n");
      yield* Ref.set(hub.failing, ["report.md"]);
      yield* play.click(button("Save"));
      yield* TestClock.adjust("5 minutes");
      yield* TestHost.settle;
      assert.equal(kept.size, 1);

      yield* visit("/library");
      yield* change([withVersion(report, [savedFile("report.md", 5_000_000, "3")])]);
      yield* visit(AppRoute.print(latest));
      yield* play.click(button("Continue editing"));
      yield* TestHost.settle;
      yield* play.expect(editor).toHaveValue("Lift with two people.\n");

      yield* discard(play);
      yield* play.expect(editor).toHaveCount(0);
      yield* play.expect(button("Continue editing")).toHaveCount(0);
      assert.equal(kept.size, 0);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a different account using the same browser cannot resume the previous account's draft",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, kept, visit } = yield* openReport(chores);
      const key = newDraftKey({ owner: "another-account", item, path: "report.md" });
      keepDraft(key, {
        text: "Private notes",
        form: { marked: false, newline: "\n" },
        sha256: "0",
      });
      yield* visit("/library");
      yield* visit(AppRoute.print(latest));
      yield* play.expect(button("Continue editing")).toHaveCount(0);
      yield* play.click(button("Edit"));
      yield* TestHost.settle;
      yield* play.expect(editor).toHaveValue(chores);
      assert([...kept.keys()].some((revision) => revision.startsWith(key)));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "saving one editor's text keeps the text left in another tab",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, kept, visit } = yield* openReport("Lift by hand.\n");
      yield* play.click(button("Edit"));
      yield* TestHost.settle;
      yield* play.type(editor, "Lift with two people.\n");

      const place = { owner: "tester", item, path: "report.md" };
      const form = { marked: false, newline: "\n" };
      keepDraft(newDraftKey(place), { text: "Lift with a hoist.\n", form, sha256: "0" });
      yield* play.click(button("Save"));
      yield* TestHost.settle;
      yield* play.expect(editor).toHaveCount(0);
      assert.equal(kept.size, 1);

      yield* visit("/library");
      yield* visit(AppRoute.print(latest));
      yield* play.click(button("Continue editing"));
      yield* TestHost.settle;
      yield* play.expect(editor).toHaveValue("Lift with a hoist.\n");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an item archived while someone is typing keeps their text and says to restore it",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, change } = yield* openReport("Lift by hand.\n");
      yield* play.click(button("Edit"));
      yield* TestHost.settle;
      yield* play.type(editor, "Lift with two people.\n");
      yield* Ref.set(hub.archives, [archivedByAgent(item)]);
      yield* change([report]);

      yield* play.expect(Locator.text("Restore this item to save your changes.")).toExist();
      yield* play.expect(editor).toHaveValue("Lift with two people.\n");
      yield* play.expect(button("Save")).toHaveAttribute("aria-disabled", "true");
      assert.deepEqual(hub.saves, []);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "the page goes back to an earlier version's tasks when the ticked version is moved to the trash",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, change, visit } = yield* openReport(chores);
      yield* play.change(task("Prime the pump"), { checked: true });
      yield* visit("/library");
      yield* afterAMoment;
      yield* change(yield* Ref.get(hub.items));
      yield* visit(AppRoute.print(latest));
      assert.equal(hub.saves.length, 1);
      yield* play.expect(task("Prime the pump")).toBeChecked();

      yield* Ref.set(hub.trashed, [{ item, version: 3 }]);
      yield* change(yield* Ref.get(hub.items));
      yield* play.expect(task("Prime the pump")).toBeChecked(false);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a ticked version moved to the trash before the page shows it leaves no tick behind",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, change, visit } = yield* openReport(chores);
      yield* play.change(task("Prime the pump"), { checked: true });
      yield* visit("/library");
      yield* afterAMoment;
      assert.equal(hub.saves.length, 1);

      yield* Ref.set(hub.trashed, [{ item, version: 3 }]);
      yield* change(yield* Ref.get(hub.items));
      yield* visit(AppRoute.print(latest));
      yield* play.expect(task("Prime the pump")).toBeChecked(false);
      yield* play.click(button("Edit"));
      yield* play.expect(editor).toHaveValue(chores);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "Edit uses the current version when a checkbox save went straight to the trash",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, change } = yield* openReport(chores);
      yield* play.change(task("Prime the pump"), { checked: true });
      yield* afterAMoment;
      assert.equal(hub.saves.length, 1);
      yield* play.expect(button("Edit")).toHaveAttribute("aria-disabled", "true");
      yield* Ref.set(hub.trashed, [{ item, version: 3 }]);
      yield* change(yield* Ref.get(hub.items));
      yield* play.expect(task("Prime the pump")).toBeChecked(false);
      yield* play.click(button("Edit"));
      yield* play.expect(editor).toHaveValue(chores);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "editing waits for a tick to be saved, so it can't undo it",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, change } = yield* openReport(chores);
      yield* play.change(task("Prime the pump"), { checked: true });
      yield* play.expect(button("Edit")).toHaveAttribute("aria-disabled", "true");

      yield* afterAMoment;
      yield* change(yield* Ref.get(hub.items));
      yield* play.click(button("Edit"));
      yield* TestHost.settle;
      yield* play.expect(editor).toHaveValue(chores.replace("[ ] Prime", "[x] Prime"));
      assert.equal(hub.saves.length, 1);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "closing the editor during a save leaves no draft once the save finishes",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, kept, newest } = yield* openReport("Lift by hand.\n");
      yield* play.click(button("Edit"));
      yield* TestHost.settle;
      yield* play.type(editor, "Lift with two people.\n");
      yield* Ref.set(hub.failing, ["report.md"]);
      yield* play.click(button("Save"));
      yield* TestClock.adjust("2 seconds");
      yield* play.click(button("Close editor"));
      assert.equal(kept.size, 1);

      yield* Ref.set(hub.failing, []);
      yield* TestClock.adjust("1 minute");
      yield* TestHost.settle;
      assert.equal(newest(3), "Lift with two people.\n");
      assert.equal(kept.size, 0);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a draft still says a newer version was saved after a failed save, and shows that version's pictures once it's opened",
  testEffect(() =>
    Effect.gen(function* () {
      const picture = "![Flow](charts/flow.png)\n";

      const { play, hub, saveElsewhere, visit } = yield* openReport(picture);

      const drawn = Locator.tag("img").pipe(
        Locator.inside(HtmlLocator.role("region", { name: "Preview" })),
      );

      yield* play.click(button("Edit"));
      yield* TestHost.settle;
      yield* play.type(editor, `Mine. ${picture}`);
      yield* saveElsewhere(`Theirs. ${picture}`);
      yield* Ref.set(hub.failing, ["report.md"]);
      yield* play.click(button("Save"));
      yield* TestHost.settle;
      yield* keepMine(play);
      yield* TestClock.adjust("10 minutes");
      yield* TestHost.settle;
      yield* play.expect(Locator.text(unreachable)).toExist();

      yield* visit("/library");
      yield* visit(AppRoute.print(latest));
      yield* play.click(button("Continue editing"));
      yield* TestHost.settle;
      yield* play.expect(Locator.text(savedMeanwhile)).toExist();

      yield* saveElsewhere(`Theirs again. ${picture}`);
      yield* discard(play);
      yield* TestClock.adjust("1 second");
      yield* TestHost.settle;
      yield* play.expect(editor).toHaveValue(`Theirs again. ${picture}`);
      assert(String(play.root.get(drawn).attrs?.src).includes(`/${item}/4/`));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a draft the browser can't store again isn't left without asking",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, kept, visit } = yield* openReport("Lift by hand.\n");
      const place = { owner: "tester", item, path: "report.md" };
      const form = { marked: false, newline: "\n" };
      keepDraft(newDraftKey(place), { text: "Lift with a hoist.\n", form, sha256: "0" });
      yield* visit("/library");
      yield* visit(AppRoute.print(latest));

      kept.set = () => {
        throw new Error("The storage is full.");
      };

      yield* play.click(button("Continue editing"));
      yield* TestHost.settle;
      yield* play.expect(editor).toHaveValue("Lift with a hoist.\n");
      yield* play.click(button("Close editor"));
      assert(play.root.query(HtmlLocator.role("dialog", { name: "Discard changes" })));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

for (const action of [
  "discard",
  "save",
  "discard after another tab edits",
  "discard after storage recovers",
] as const) {
  test(
    `resuming with full storage supports ${action}`,
    testEffect(() =>
      Effect.gen(function* () {
        const { play, kept, visit, newest, hub } = yield* openReport("Original\n");
        const key = newDraftKey({ owner: "tester", item, path: "report.md" });
        const form = { marked: false, newline: "\n" };
        keepDraft(key, { text: "My draft\n", form, sha256: "0".repeat(64) });
        yield* visit("/library");
        yield* visit(AppRoute.print(latest));
        const write = kept.set.bind(kept);

        kept.set = () => {
          throw new Error("The storage is full.");
        };

        yield* play.click(button("Continue editing"));
        yield* TestHost.settle;
        yield* play.expect(editor).toHaveValue("My draft\n");
        const [revision] = kept.keys();
        assert(revision && revision.startsWith(key));

        if (action === "discard after storage recovers") {
          kept.set = write;
          yield* play.type(editor, "New text\n");
          yield* Ref.set(hub.failing, ["report.md"]);
          yield* play.click(button("Save"));
          yield* TestClock.adjust("5 minutes");
          yield* TestHost.settle;
          yield* play.expect(Locator.text(unreachable)).toExist();
          assert.equal(kept.size, 1);
          assert(!kept.has(revision));
          assert.equal(findDraft({ owner: "tester", item, path: "report.md" })?.text, "New text\n");
          yield* Ref.set(hub.failing, []);
        }

        if (action === "discard after another tab edits") {
          kept.set = write;
          keepDraft(key, { text: "Other changes\n", form, sha256: "0".repeat(64) });
        }

        if (action === "save") {
          yield* play.click(button("Save"));
          yield* TestHost.settle;
          assert.equal(newest(3), "My draft\n");
        } else {
          yield* discard(play);
          yield* play.click(button("Close editor"));
          yield* TestHost.settle;
        }

        yield* visit("/library");
        yield* visit(AppRoute.print(latest));

        if (action === "discard after another tab edits") {
          yield* play.click(button("Continue editing"));
          yield* TestHost.settle;
          yield* play.expect(editor).toHaveValue("Other changes\n");
        } else {
          assert.equal(kept.size, 0);
          yield* play.expect(button("Continue editing")).toHaveCount(0);
        }
      }).pipe(Effect.provide(TestHost.layer())),
    ),
  );
}
