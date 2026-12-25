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

import type { LibraryListing } from "@fleetfrog/protocol/library/libraryItem";
import type { ProjectRecord } from "@fleetfrog/protocol/projects";

import type { ProjectRoute } from "./projectSelection.ts";

const open = Effect.fnUntraced(function* (
  records: ReadonlyArray<ProjectRecord>,
  items: ReadonlyArray<LibraryListing> = [],
  search: ProjectRoute["search"] = {},
) {
  const hub = yield* sessionHubWithLibrary(items);
  hub.records.push(...records);

  const { play } = yield* openProjectTab(hub.layer, { tab: "records", ...search }, (h, route) =>
    ProjectRecords(h, {
      props: { owner: "tester", projectId: orchard, machines: snapshot.machines, route },
    }),
  );

  return { hub, play };
});

const changes = (requests: ReadonlyArray<{ readonly tag: string; readonly payload: unknown }>) =>
  requests.filter(({ tag }) => tag !== "ListGrants");

const button = (name: string) => HtmlLocator.role("button", { name });
const field = (name: string) => HtmlLocator.role("textbox", { name });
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
      yield* play.change(HtmlLocator.role("combobox"), `${lid.item}/3`);
      yield* play.click(button("Add result"));
      yield* TestHost.settle;
      yield* play.expect(rows).toHaveText(/The lid fits.*Lid.*You/su);
      assert(!play.root.query(Locator.text("No session linked")));
      yield* play.expect(add).toBeFocused();

      yield* play.click(add);
      yield* play.click(HtmlLocator.role("radio", { name: "Result" }));
      yield* play.change(HtmlLocator.role("combobox"), `${lid.item}/3`);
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
  "the version chosen for a result stays listed after a newer one is saved",
  testEffect(() =>
    Effect.gen(function* () {
      const lid = (versions: number) =>
        listing(
          savedItem(1, { title: "Lid", kind: "model", files: [savedFile("a.stl")], versions }),
        );

      const items = [lid(3)];
      const { play } = yield* open([], items);
      const picker = HtmlLocator.role("combobox");
      yield* play.click(button("Add record"));
      yield* play.click(HtmlLocator.role("radio", { name: "Result" }));
      yield* play.change(picker, `${lid(3).item}/3`);
      items.splice(0, 1, lid(4));
      yield* TestClock.adjust("5 minutes");
      yield* TestHost.settle;
      assert(play.root.query(Locator.text("Lid (v4)")));
      assert(play.root.query(Locator.text("Lid (v3)")));
      yield* play.expect(picker).toHaveValue(`${lid(3).item}/3`);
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
