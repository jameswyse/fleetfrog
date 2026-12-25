import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { listing, savedFile, savedItem } from "../library/testLibrary.ts";
import { orchard, pumpSession, sessionHubWithLibrary, snapshot } from "../sessions/testSessions.ts";
import { ProjectRecords } from "./ProjectRecords.ts";
import { testRecord } from "./testProjects.ts";
import { openProjectTab } from "./testProjectTab.ts";

import type { LibraryItem, LibraryListing } from "@fleetfrog/protocol/library/libraryItem";
import type { ProjectRecord } from "@fleetfrog/protocol/projects";

import type { ProjectRoute } from "./projectSelection.ts";

const open = Effect.fnUntraced(function* (
  records: ReadonlyArray<ProjectRecord>,
  items: ReadonlyArray<LibraryListing> = [],
  search: ProjectRoute["search"] = {},
  opened: ReadonlyArray<LibraryItem> = [],
) {
  const hub = yield* sessionHubWithLibrary(items, [], opened);
  hub.records.push(...records);

  const { play } = yield* openProjectTab(hub.layer, { tab: "records", ...search }, (h, route) =>
    ProjectRecords(h, {
      props: { owner: "tester", projectId: orchard, machines: snapshot.machines, route },
    }),
  );

  return { hub, play };
});

const openedItem = ({
  item,
  title,
  project,
  folder,
  pinned,
  versions,
  files,
}: ReturnType<typeof savedItem>): LibraryItem => ({
  item,
  title,
  project,
  folder,
  pinned,
  versions,
  createdAt: versions[0].savedAt,
  size: versions[0].size,
  trashedAt: null,
  decisions: [],
  shown: { version: versions[0].version, lead: files[0], files, preview: false },
});

const changes = (requests: ReadonlyArray<{ readonly tag: string; readonly payload: unknown }>) =>
  requests.filter(({ tag }) => tag !== "ListGrants");

const button = (name: string) => HtmlLocator.role("button", { name });
const field = (name: string) => HtmlLocator.role("textbox", { name });
const itemChooser = HtmlLocator.role("combobox", { name: "Library item (optional)" });
const versionChooser = HtmlLocator.role("combobox", { name: "Version" });
const rows = HtmlLocator.role("listitem");
const dialog = HtmlLocator.role("dialog");
const chosen = Locator.and(rows, Locator.attr("aria-current", "true"));

test(
  "only current results can be confirmed, and a deletion names the result it restores",
  testEffect(() =>
    Effect.gen(function* () {
      const result = testRecord("Revision seven fits", { kind: "result" });
      const { recordId } = result;

      const { hub, play } = yield* open([
        result,
        testRecord("Print it in PETG"),
        testRecord("Revision six fits", { kind: "result", replacedBy: recordId }),
      ]);

      assert.equal(play.root.all(rows).length, 2);
      assert(!play.root.query(button("Confirm Print it in PETG")));
      yield* play.click(HtmlLocator.role("button", { name: /^1 earlier version of/u }));
      assert.equal(play.root.all(rows).length, 3);
      assert(!play.root.query(button("Confirm Revision six fits")));
      assert(!play.root.query(button("Edit Revision six fits")));
      yield* play.click(button("Confirm Revision seven fits"));
      yield* TestHost.settle;
      yield* play.click(button("Delete Revision seven fits"));
      assert(play.root.query(Locator.text('This puts "Revision six fits" back in force.')));
      yield* play.click(button("Delete record"));
      yield* TestHost.settle;
      const payload = { projectId: orchard, recordId };
      assert.deepEqual(changes(hub.requests), [
        { tag: "ConfirmRecord", payload },
        { tag: "DeleteRecord", payload },
      ]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a result is added with the Library version it's about, and a decision without one",
  testEffect(() =>
    Effect.gen(function* () {
      const lid = listing(
        savedItem(1, { title: "Lid", kind: "model", files: [savedFile("lid.stl")], versions: 3 }),
      );

      const { hub, play } = yield* open([], [lid]);
      const add = button("Add record");

      yield* play.click(add);
      assert(play.root.query(HtmlLocator.role("dialog", { name: "Add record" })));
      yield* play.click(button("Add decision"));
      yield* play.expect(field("Title")).toBeFocused();
      yield* play.expect(dialog).toHaveText(/Enter a title/u);
      yield* play.click(HtmlLocator.role("radio", { name: "Result" }));
      yield* play.type(field("Title"), "  The lid\nfits ");
      yield* play.change(itemChooser, lid.item);
      yield* play.click(button("Add result"));
      yield* TestHost.settle;
      yield* play.expect(rows).toHaveText(/The lid fits.*Lid.*You/su);
      assert(!play.root.query(Locator.text("No session linked")));
      yield* play.expect(add).toBeFocused();

      yield* play.click(add);
      yield* play.click(HtmlLocator.role("radio", { name: "Result" }));
      yield* play.change(itemChooser, lid.item);
      yield* play.click(HtmlLocator.role("radio", { name: "Decision" }));
      yield* play.type(field("Title"), "Keep the clearance");
      yield* play.keydown(field("Title"), "Enter");
      yield* TestHost.settle;

      const [first, second] = changes(hub.requests);
      assert.match(first, {
        payload: {
          kind: "result",
          title: "The lid fits",
          library: { item: lid.item, version: 3 },
        },
      });
      assert.match(second, { payload: { kind: "decision", title: "Keep the clearance" } });
      assert.notContains(JSON.stringify(second), "library");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a result can be about an earlier version of an item, and an edit can move it to another",
  testEffect(() =>
    Effect.gen(function* () {
      const files = [savedFile("lid.stl")] as const;
      const lid = savedItem(1, { title: "Lid", kind: "model", files, versions: 3 });
      const plug = savedItem(2, { title: "Plug", kind: "model", files });
      const { item } = lid;
      const items = [listing(lid), listing(plug)];
      const { hub, play } = yield* open([], items, {}, [openedItem(lid)]);

      yield* play.click(button("Add record"));
      yield* play.click(HtmlLocator.role("radio", { name: "Result" }));
      yield* play.type(field("Title"), "The lid fits");
      yield* play.change(itemChooser, plug.item);
      yield* play.expect(versionChooser).toBeAbsent();
      yield* play.change(itemChooser, item);
      yield* TestHost.settle;
      yield* play.expect(versionChooser).toHaveValue("3");
      yield* play.change(versionChooser, "2");
      yield* play.click(button("Add result"));
      yield* TestHost.settle;

      yield* play.click(button("Edit The lid fits"));
      yield* TestHost.settle;
      yield* play.expect(itemChooser).toHaveValue(item);
      yield* play.expect(versionChooser).toHaveValue("2");
      yield* play.change(versionChooser, "1");
      yield* play.click(HtmlLocator.role("button", { name: /^Save/u }));
      yield* TestHost.settle;

      assert.match(changes(hub.requests), [
        { tag: "Record", payload: { kind: "result", library: { item, version: 2 } } },
        { tag: "Record", payload: { kind: "result", library: { item, version: 1 } } },
      ]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an edit replaces the record, keeps the earlier version and saves nothing when nothing changed",
  testEffect(() =>
    Effect.gen(function* () {
      const kept = testRecord("Keep the clearance", { explanation: "The plug jammed." });
      const { hub, play } = yield* open([kept]);

      yield* play.click(button("Edit Keep the clearance"));
      yield* play.click(button("Save"));
      assert(!play.root.query(dialog));
      assert.deepEqual(changes(hub.requests), []);

      yield* play.click(button("Edit Keep the clearance"));
      yield* play.type(field("Title"), "Keep 0.4 mm of clearance");
      yield* play.click(button("Save"));
      yield* TestHost.settle;
      assert.match(changes(hub.requests), [
        {
          tag: "Record",
          payload: {
            title: "Keep 0.4 mm of clearance",
            explanation: "The plug jammed.",
            replaces: kept.recordId,
          },
        },
      ]);
      yield* play.expect(button("Edit Keep 0.4 mm of clearance")).toBeFocused();
      yield* play.click(HtmlLocator.role("button", { name: /^1 earlier version of/u }));
      assert(play.root.query(Locator.text("Keep the clearance")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "editing a claimed result says it also confirms it, and confirms it when nothing changed",
  testEffect(() =>
    Effect.gen(function* () {
      const library = { item: crypto.randomUUID(), version: 2, title: "Lid" };
      const claim = testRecord("The lid fits", { kind: "result", library });
      const { hub, play } = yield* open([claim]);
      yield* play.click(button("Edit The lid fits"));
      yield* play.click(button("Save and confirm"));
      yield* TestHost.settle;
      yield* play.click(button("Edit The lid fits"));
      yield* play.type(field("Title"), "The lid fits the plug");
      yield* play.click(button("Save and confirm"));
      yield* TestHost.settle;
      assert.match(changes(hub.requests), [
        { tag: "ConfirmRecord", payload: { recordId: claim.recordId } },
        {
          tag: "Record",
          payload: {
            replaces: claim.recordId,
            library: { item: library.item, version: library.version },
          },
        },
      ]);
      yield* play.click(button("Edit The lid fits the plug"));
      assert(play.root.query(button("Save")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an edit that lost to another keeps what was typed, shows the other one and then replaces it",
  testEffect(() =>
    Effect.gen(function* () {
      const lid = (version: number) => ({ item: crypto.randomUUID(), version, title: "Lid" });
      const kept = testRecord("Keep the clearance", { library: lid(2) });
      const { hub, play } = yield* open([kept]);

      yield* play.click(button("Edit Keep the clearance"));
      yield* play.type(field("Title"), "Keep 0.4 mm of clearance");
      const other = testRecord("Drop the clearance", { library: lid(3) });
      hub.records.splice(0, 1, other, { ...kept, replacedBy: other.recordId });
      yield* play.click(button("Save"));
      yield* TestHost.settle;
      yield* play.expect(field("Title")).toHaveValue("Keep 0.4 mm of clearance");
      yield* play
        .expect(dialog)
        .toHaveText(/changed while you were editing.*Drop the clearance.*Lid \(v3\)/su);

      yield* play.click(button("Save"));
      yield* TestHost.settle;
      assert(!play.root.query(dialog));
      const attempts = changes(hub.requests);
      assert.equal(attempts.length, 2);
      assert.match(attempts[1], {
        payload: {
          title: "Keep 0.4 mm of clearance",
          replaces: other.recordId,
          library: { version: 2 },
        },
      });
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "coming back to the page at once shows what changed while it was hidden",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, play } = yield* open([testRecord("Keep the clearance")]);
      yield* TestHost.setVisible(false);
      hub.records.push(testRecord("Drop the clearance"));
      yield* TestHost.setVisible(true);
      yield* TestHost.settle;
      assert(play.root.query(Locator.text("Drop the clearance")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "text typed for a record that was deleted meanwhile can be saved as a new one",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, play } = yield* open([testRecord("Keep the clearance")]);
      yield* play.click(button("Edit Keep the clearance"));
      yield* play.type(field("Title"), "Keep 0.4 mm of clearance");
      hub.records.splice(0, 1);
      yield* TestClock.adjust("30 seconds");
      yield* TestHost.settle;
      yield* play.expect(dialog).toHaveText(/deleted while you were editing/u);
      yield* play.click(button("Save"));
      yield* TestHost.settle;
      const [saved] = changes(hub.requests);
      assert.match(saved, { payload: { title: "Keep 0.4 mm of clearance" } });
      assert.notContains(JSON.stringify(saved), "replaces");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "trying again after a lost reply repeats the same command, so the hub can't save it twice",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, play } = yield* open([]);
      yield* hub.interruptOnly("Record");
      yield* play.click(button("Add record"));
      yield* play.type(field("Title"), "Keep the clearance");
      yield* play.click(button("Add decision"));
      yield* TestHost.settle;
      yield* play.expect(dialog).toHaveText(/Couldn't save/u);
      yield* hub.recover;
      yield* play.click(button("Add decision"));
      yield* TestHost.settle;
      const [first, second] = changes(hub.requests);
      assert(first);
      assert.deepEqual(second, first);
      assert.equal(play.root.all(rows).length, 1);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "trying an edit again after a lost reply replaces what someone else saved meanwhile",
  testEffect(() =>
    Effect.gen(function* () {
      const kept = testRecord("Keep the clearance");
      const { hub, play } = yield* open([kept]);
      yield* play.click(button("Edit Keep the clearance"));
      yield* play.type(field("Title"), "Keep 0.4 mm of clearance");
      yield* hub.interruptOnly("Record");
      const other = testRecord("Drop the clearance");
      hub.records.splice(0, 1, other, { ...kept, replacedBy: other.recordId });
      yield* play.click(button("Save"));
      yield* TestHost.settle;
      yield* play.expect(dialog).toHaveText(/Drop the clearance.*Couldn't save/su);
      yield* hub.recover;
      yield* play.click(button("Save"));
      yield* TestHost.settle;
      assert.match(changes(hub.requests).at(-1), { payload: { replaces: other.recordId } });
      assert(play.root.query(button("Edit Keep 0.4 mm of clearance")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "the version chosen for a result stays chosen after a newer one is saved",
  testEffect(() =>
    Effect.gen(function* () {
      const lid = (versions: number) =>
        savedItem(1, { title: "Lid", kind: "model", files: [savedFile("a.stl")], versions });

      const items = [listing(lid(3))];
      const opened = [openedItem(lid(3))];
      const { play } = yield* open([], items, {}, opened);
      yield* play.click(button("Add record"));
      yield* play.click(HtmlLocator.role("radio", { name: "Result" }));
      yield* play.change(itemChooser, lid(3).item);
      yield* TestHost.settle;
      items.splice(0, 1, listing(lid(4)));
      opened.splice(0, 1, openedItem(lid(4)));
      yield* TestClock.adjust("5 minutes");
      yield* TestHost.settle;
      assert(play.root.query(Locator.text("v4 ·")));
      yield* play.expect(versionChooser).toHaveValue("3");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a link to an earlier version opens it below the record that replaced it",
  testEffect(() =>
    Effect.gen(function* () {
      const current = testRecord("Revision seven fits", { kind: "result" });

      const earlier = testRecord("Revision six fits", {
        kind: "result",
        replacedBy: current.recordId,
      });

      const { play } = yield* open([current, earlier], [], { record: earlier.recordId });
      yield* play.expect(chosen).toHaveText(/Revision seven fits.*Revision six fits/su);
      assert.equal(play.root.all(rows).length, 2);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a record's session link opens where the record was saved",
  testEffect(() =>
    Effect.gen(function* () {
      const saved = testRecord("Revision seven fits", {
        source: {
          session: pumpSession,
          title: "Fit the pump",
          tool: "codex",
          machine: "bench",
          from: 42,
          numbering: 1,
        },
      });

      const { play } = yield* open([saved]);
      const link = play.root.get(HtmlLocator.role("link", { name: "Fit the pump" }));
      assert.match(String(link.attrs?.href), /[?&]at=42&numbering=1\b/);
      yield* play.expect(rows).toHaveText(/Fit the pump.*You/su);
      yield* play.expect(Locator.text("Codex on")).toBeAbsent();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
