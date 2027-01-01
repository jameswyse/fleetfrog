import { Effect, Layer, Option, Queue, Ref, SubscriptionRef } from "effect";
import { TestClock } from "effect/testing";
import { HtmlLocator, TestMediaQueries } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { ProjectId } from "@fleetfrog/protocol/domain/history";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { SavedPage, type PageScripts } from "@fleetfrog/protocol/library/savedPage";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { phoneWidth } from "../overview/phoneDetails.ts";
import { orchard, studio, studioPicture, workshop } from "../sessions/testSessions.ts";
import { filesFromInput } from "./adding/chosenFiles.ts";
import { droppedFiles } from "./adding/droppedFiles.ts";
import { watchFrame } from "./preview/page/watchFrame.ts";
import {
  addedItem,
  archivedByAgent,
  erasedFolder,
  itemId,
  orchardItems,
  savedFile,
  savedItem,
  withVersion,
} from "./testLibrary.ts";
import { openPage } from "./testLibraryPage.ts";

import type { Preferences } from "@fleetfrog/protocol/domain/preferences";

const savedPage = (scripts: PageScripts) => () =>
  SavedPage.cases.Page.make({ address: "/library-pages/index.html", scripts });

const link = (name: string | RegExp) => HtmlLocator.role("link", { name });
const button = (name: string | RegExp) => HtmlLocator.role("button", { name });
const searchBox = HtmlLocator.role("searchbox", { name: "Search the Library" });

const inTabs = Locator.inside(HtmlLocator.role("navigation", { name: "Library" }));
const heading = (name: string) => HtmlLocator.role("heading", { name });

const shelfSearch = (shelf: "Archive" | "Trash") =>
  HtmlLocator.role("searchbox", { name: "Search " + shelf });

const menuItem = (name: string) => HtmlLocator.role("menuitem", { name });

const versionList = HtmlLocator.role("list", { name: "Versions" });

const latest = (index: number) => AppRoute.LibraryItem({ params: { item: itemId(index) } });

const twoVersions = [
  savedItem(1, {
    title: "Pump report",
    kind: "document",
    files: [savedFile("report.md"), savedFile("charts/flow.png"), savedFile("order.txt")],
    versions: 2,
  }),
] as const;

const numberedNotes = (...indexes: readonly number[]) =>
  indexes.map((index) =>
    savedItem(index, { title: `Note ${index}`, kind: "document", files: [savedFile("note.md")] }),
  );

const sortByName = (
  { state }: Effect.Success<ReturnType<typeof openPage>>["preferences"],
  layout: "list" | "grid",
) =>
  SubscriptionRef.update(state, (saved) => ({
    ...saved,
    library: { ...saved.library, layout, sort: { by: "title" as const, descending: false } },
  }));

const report = (text: string) => ({ text, items: twoVersions });

test(
  "search stays in the open Library folder and keeps each ancestor link",
  testEffect(() =>
    Effect.gen(function* () {
      const items = [
        savedItem(1, {
          title: "Tide schedule",
          kind: "document",
          project: orchard,
          folder: "Tides/Forecasts",
          files: [savedFile("tides.md")],
        }),
        savedItem(2, {
          title: "Tide records",
          kind: "document",
          project: orchard,
          files: [savedFile("records.md")],
        }),
      ];

      const { play, preferences } = yield* openPage(
        AppRoute.Library({ search: { directory: itemId(996) } }),
        { items },
      );

      yield* SubscriptionRef.update(preferences.state, (saved) => ({
        ...saved,
        library: { ...saved.library, layout: "grid" as const },
      }));
      yield* TestHost.settle;

      const inPath = Locator.inside(HtmlLocator.role("navigation", { name: "Folder path" }));
      const inLibrary = Locator.inside(HtmlLocator.role("navigation", { name: "Library" }));

      yield* play.expect(link("Folders").pipe(inLibrary)).toHaveAttribute("aria-current", "page");
      yield* play.expect(link("Recent").pipe(inLibrary)).toHaveAttribute("href", "/library");
      yield* play.expect(button("Search this folder")).toHaveAttribute("aria-expanded", "false");
      yield* play.click(button("Search this folder"));
      yield* play.type(HtmlLocator.role("searchbox", { name: "Search this folder" }), "Tide");
      yield* TestClock.adjust("300 millis");
      yield* TestHost.settle;
      yield* play.expect(link("Tide schedule")).toExist();
      yield* play.expect(link("Tide records")).toBeAbsent();

      for (const [name, href] of [
        ["Folders", "/library?browse=folders"],
        ["Projects", "/library?browse=projects"],
        ["Orchard", `/library?directory=${itemId(998)}`],
        ["Tides", `/library?directory=${itemId(997)}`],
      ] as const) {
        const crumb = play.root.get(link(name).pipe(inPath));
        assert.equal(crumb.attrs?.href, href);
        assert.equal(Locator.textOf(crumb), name);
      }

      yield* play
        .expect(link("Back to folders"))
        .toHaveAttribute("href", `/library?directory=${itemId(997)}`);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "Previous and Next step through the list you searched and filtered",
  testEffect(() =>
    Effect.gen(function* () {
      const items = [
        ...orchardItems,
        savedItem(5, { title: "Pump photo", kind: "image", files: [savedFile("pump.png")] }),
        savedItem(6, { title: "Pump manual", kind: "document", files: [savedFile("manual.md")] }),
        savedItem(7, { title: "Pump costs", kind: "document", files: [savedFile("costs.md")] }),
      ];

      const { play, follow, change, address } = yield* openPage(
        AppRoute.Library({ search: { type: "documents" } }),
        { items },
      );

      yield* play.type(searchBox, "pump");
      yield* TestClock.adjust("300 millis");
      yield* TestHost.settle;
      yield* follow(link("Pump report"));
      yield* play.expect(Locator.text("1 of 3")).toExist();

      yield* change([
        ...items,
        savedItem(8, { title: "Pump rota", kind: "document", files: [savedFile("rota.md")] }),
      ]);
      yield* play.expect(Locator.text("1 of 3")).toExist();
      yield* change(items);
      yield* follow(link("Next item"));
      assert.equal(address(), `/library/${itemId(6)}`);
      yield* play.expect(Locator.text("2 of 3")).toExist();

      yield* follow(link("Back to the Library"));
      assert.equal(address(), "/library?type=documents");
      assert.equal(HtmlLocator.value(play.root.get(searchBox)), "pump");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a save without a session shows the app and machine the client reported",
  testEffect(() =>
    Effect.gen(function* () {
      const item = savedItem(1, {
        kind: "document",
        title: "Valve plan",
        files: [savedFile("plan.md")],
        reportedOrigin: {
          app: "FleetFrog CLI",
          machine: MachineId.make(studio),
          machineName: "Old name",
        },
      });

      const appOnly = savedItem(2, {
        kind: "document",
        title: "Valve notes",
        files: [savedFile("notes.md")],
        reportedOrigin: { app: "Executor", machine: null },
      });

      const missing = savedItem(3, {
        kind: "document",
        title: "Valve sizes",
        files: [savedFile("sizes.md")],
        reportedOrigin: {
          app: "FleetFrog CLI",
          machine: MachineId.make(itemId(900)),
          machineName: "Workshop PC",
        },
      });

      const { play, follow, preferences } = yield* openPage(AppRoute.Library({ search: {} }), {
        items: [item, appOnly, missing],
      });

      assert(!Locator.textOf(play.root.get(link("Valve sizes"))).includes("Workshop PC"));
      yield* SubscriptionRef.update(preferences.state, (saved) => ({
        ...saved,
        library: { ...saved.library, hiddenColumns: ["size"] as const },
      }));
      yield* TestHost.settle;

      yield* play.expect(link("Valve notes")).toHaveText(/Executor/u);
      yield* play.expect(link("Valve sizes")).toHaveText(/Workshop PC/u);

      yield* play.expect(link("Valve plan")).toHaveText(/Studio/u);
      assert(play.root.query(studioPicture.pipe(Locator.inside(link("Valve plan")))));
      const notes = Locator.textOf(play.root.get(link("Valve notes")));
      assert(!notes.replaceAll("Saved by Executor", "").includes("Executor"));
      yield* follow(link("Valve plan"));
      yield* play.expect(Locator.text("FleetFrog CLI on Studio")).toExist();
      assert(!play.root.query(link("Which pump suits the orchard?")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "Previous and Next follow Recent across projects in the order shown before opening the file",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, follow, address } = yield* openPage(AppRoute.Library());
      yield* follow(link("Pump report"));
      yield* play.expect(Locator.text("2 of 4")).toExist();
      yield* follow(link("Next item"));
      assert.equal(address(), AppRoute.print(latest(3)));
      yield* play.expect(Locator.text("3 of 4")).toExist();
      yield* follow(link("Previous item"));
      assert.equal(address(), AppRoute.print(latest(2)));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "Recent shows the newest 100 and a search finds an older save",
  testEffect(() =>
    Effect.gen(function* () {
      const items = Array.from({ length: 101 }, (_, n) =>
        savedItem(n + 1, {
          title: `Report ${n + 1}`,
          kind: "document",
          files: [savedFile("report.md")],
        }),
      );

      const { play } = yield* openPage(AppRoute.Library(), { items });
      assert.equal(play.root.all(link(/^Report /u)).length, 100);
      yield* play.expect(link("Report 101")).toBeAbsent();
      yield* play.type(searchBox, "Report 101");
      yield* TestClock.adjust("300 millis");
      yield* TestHost.settle;
      yield* play.expect(link("Report 101")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

const keptSearches = [
  {
    where: "the Library",
    list: AppRoute.Library({ search: { type: "documents" } }),
    back: "Back to the Library",
  },
  {
    where: "a project",
    list: AppRoute.Project({
      params: { projectId: orchard },
      search: { tab: "library", type: "documents" },
    }),
    back: "Back to project",
  },
] as const;

for (const { where, list, back: returnLink } of keptSearches) {
  test(
    `a search in ${where} is still there after opening the session that made an item`,
    testEffect(() =>
      Effect.gen(function* () {
        const pump = (index: number, title: string) =>
          savedItem(index, {
            title,
            kind: "document",
            files: [savedFile("report.md")],
            project: orchard,
          });

        const { play, follow, back, address } = yield* openPage(list, {
          items: [pump(1, "Pump report"), pump(2, "Seed list"), pump(3, "Pump manual")],
        });

        yield* play.type(searchBox, "pump");
        yield* TestClock.adjust("300 millis");
        yield* TestHost.settle;
        yield* follow(link("Pump report"));
        yield* follow(link("Which pump suits the orchard?"));
        assert.match(String(address()), /^\/sessions\//u);

        const returnsToSearch = Effect.gen(function* () {
          yield* follow(link(returnLink));
          assert.equal(address(), AppRoute.print(list));
          assert.equal(HtmlLocator.value(play.root.get(searchBox)), "pump");
          yield* play.expect(link("Seed list")).toBeAbsent();
        });

        yield* returnsToSearch;
        yield* back;
        yield* back;
        yield* play.expect(Locator.text("1 of 2")).toExist();
        yield* returnsToSearch;
      }).pipe(Effect.provide(TestHost.layer())),
    ),
  );
}

test(
  "a search shows the best matches first with the line that matched, and Next follows that order",
  testEffect(() =>
    Effect.gen(function* () {
      const document = (index: number, title: string, excerpt: string) =>
        savedItem(index, { title, kind: "document", files: [savedFile("a.md")], excerpt });

      const { play, follow, address } = yield* openPage(AppRoute.Library(), {
        items: [
          document(1, "Water plan", "# Plan\n\n## Prime the pump by hand"),
          document(2, "Pump report", "It lifts 40 metres."),
        ],
        pageSize: 1,
      });

      yield* play.expect(link("Water plan")).toExist();
      yield* play.type(searchBox, "pump");
      yield* TestClock.adjust("300 millis");
      yield* TestHost.settle;
      yield* play.expect(button(/^Sort by Saved/)).toBeAbsent();
      yield* play.click(button("Show more"));
      yield* TestHost.settle;

      const listed = play.root
        .all(HtmlLocator.role("link", { name: /^(?:Water plan|Pump report)$/u }))
        .map((row) => Locator.textOf(row));

      assert.match(listed, [/^Pump report/u, /Prime the pump by hand/u]);
      assert(!listed[1]?.includes("##"));

      yield* follow(link("Pump report"));
      yield* follow(link("Next item"));
      assert.equal(address(), `/library/${itemId(1)}`);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "Folders expands project folders and hides empty projects until requested",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openPage(AppRoute.Library({ search: { browse: "folders" } }));
      const emptyProjects = button("Show empty projects");

      assert.equal(play.root.get(button("Projects")).attrs?.["aria-expanded"], "true");
      assert(play.root.query(Locator.tag("svg").pipe(Locator.inside(emptyProjects))));
      yield* play.expect(button("Orchard")).toBeAbsent();
      yield* play.click(button("Show empty projects"));
      yield* play.click(button("Orchard"));
      yield* TestHost.settle;
      yield* play.expect(button("Orchard")).toHaveAttribute("aria-expanded", "true");
      yield* play.expect(link("Pump report")).toExist();
      yield* play.click(button("Orchard"));
      yield* play.expect(link("Pump report")).toBeAbsent();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "the Library Folders list header shows and changes its sort",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, preferences } = yield* openPage(
        AppRoute.Library({ search: { browse: "folders" } }),
      );

      const sort = button("Folders, sorted ascending");

      yield* play.click(sort);
      yield* TestHost.settle;
      yield* play.expect(button("Folders, sorted descending")).toExist();
      assert.deepEqual((yield* SubscriptionRef.get(preferences.state)).library.sort, {
        by: "title",
        descending: true,
      });
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "Folder columns keep Details and Updated on and let files show their creation date",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, preferences } = yield* openPage(
        AppRoute.Library({ search: { browse: "folders" } }),
      );

      const created = HtmlLocator.role("checkbox", { name: "Created" });

      yield* play.click(button("View options"));
      assert(HtmlLocator.checked(play.root.get(HtmlLocator.role("checkbox", { name: "Updated" }))));
      yield* play.change(created, { checked: true });
      yield* play.click(button("Apply"));
      yield* TestHost.settle;
      const library = (yield* SubscriptionRef.get(preferences.state)).library;

      assert(library.hiddenColumns.includes("created"));
      assert(library.folderHiddenColumns);
      assert(library.folderHiddenColumns.includes("files"));
      assert(!library.folderHiddenColumns.includes("created"));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a project folder's menu links to the project",
  testEffect(() =>
    Effect.gen(function* () {
      const items = [
        savedItem(1, {
          title: "Tide schedule",
          kind: "document",
          project: orchard,
          folder: "Tides",
          files: [savedFile("tides.md")],
        }),
      ];

      const { play } = yield* openPage(AppRoute.Library({ search: { browse: "projects" } }), {
        items,
      });

      yield* play.fire(button("Actions for Orchard"), "contextmenu", {
        x: 0,
        y: 0,
        pointerType: "mouse",
      });
      const action = play.root.get(HtmlLocator.role("menuitem", { name: "Open project" }));

      assert.equal(action.attrs?.href, `/projects/${orchard}`);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a slow folder stays closed until its files are ready, and a failed open can be retried",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub } = yield* openPage(AppRoute.Library({ search: { browse: "folders" } }));
      const folder = button("Orchard");
      yield* play.click(button("Show empty projects"));
      yield* hub.answering.close;
      yield* play.click(folder);
      yield* TestHost.settle;
      yield* play.expect(folder).toHaveAttribute("aria-busy", "true");
      assert.equal(play.root.get(folder).attrs?.["aria-expanded"], "false");
      yield* Ref.set(hub.interrupted, true);
      yield* hub.answering.open;
      yield* TestHost.settle;
      assert.equal(play.root.get(folder).attrs?.["aria-expanded"], "false");
      yield* Ref.set(hub.interrupted, false);
      yield* play.click(folder);
      yield* TestHost.settle;
      yield* play.expect(link("Pump report")).toExist();
      yield* play.click(folder);
      yield* hub.answering.close;
      yield* play.click(folder);
      yield* TestHost.settle;
      yield* play.expect(link("Pump report")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "changing the folder sort keeps the first page visible without reusing a filename as a date cursor",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, preferences } = yield* openPage(
        AppRoute.Library({ search: { browse: "folders" } }),
        { pageSize: 1 },
      );

      const orderBy = (by: "title" | "saved") =>
        SubscriptionRef.update(preferences.state, (saved) => ({
          ...saved,
          library: { ...saved.library, sort: { by, descending: false } },
        }));

      yield* orderBy("title");
      yield* TestHost.settle;
      yield* play.click(button("Show empty projects"));
      yield* play.click(button("Orchard"));
      yield* TestHost.settle;
      yield* play.click(button("Show more"));
      yield* TestHost.settle;
      yield* play.expect(link("Pump report")).toExist();
      yield* hub.answering.close;
      yield* orderBy("saved");
      yield* TestHost.settle;
      yield* play.expect(link("Connector lid")).toExist();
      assert.deepEqual(
        hub.folderReads.filter((r) => r.in).map((r) => [r.sort.by, r.after?.key]),
        [
          ["name", undefined],
          ["name", "Connector lid"],
          ["changed", undefined],
        ],
      );
      yield* hub.answering.open;
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "Previous and Next step through what you searched and filtered in a project, and Back returns to it",
  testEffect(() =>
    Effect.gen(function* () {
      const inOrchard = (index: number, title: string, kind: "document" | "image" = "document") =>
        savedItem(index, { title, kind, files: [savedFile("report.md")], project: orchard });

      const items = [
        inOrchard(1, "Pump report"),
        inOrchard(2, "Seed list"),
        inOrchard(3, "Pump photo", "image"),
        savedItem(4, {
          title: "Pump rental",
          kind: "document",
          files: [savedFile("rental.md")],
          project: workshop,
        }),
        inOrchard(5, "Pump manual"),
      ];

      const tab = AppRoute.Project({
        params: { projectId: ProjectId.make(orchard) },
        search: { tab: "library", type: "documents" },
      });

      const { play, follow, visit, address } = yield* openPage(tab, { items });

      yield* play.type(searchBox, "pump");
      yield* TestClock.adjust("300 millis");
      yield* TestHost.settle;
      yield* follow(link("Pump report"));
      yield* play.expect(Locator.text("1 of 2")).toExist();
      yield* follow(link("Next item"));
      yield* play.expect(HtmlLocator.role("heading", { name: "Pump manual" })).toExist();

      yield* follow(link("Back to project"));
      assert.equal(address(), AppRoute.print(tab));
      assert.equal(HtmlLocator.value(play.root.get(searchBox)), "pump");

      yield* visit(AppRoute.Library.href());
      assert.equal(HtmlLocator.value(play.root.get(searchBox)), "");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an item opened from a link steps through its project",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, follow, address } = yield* openPage(latest(2));
      yield* play.expect(Locator.text("2 of 2")).toExist();
      yield* follow(link("Previous item"));
      assert.equal(address(), `/library/${itemId(1)}`);
      yield* play.expect(link("Previous item")).toHaveAttribute("aria-disabled", "true");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an item opened from a project steps through that project's items",
  testEffect(() =>
    Effect.gen(function* () {
      const project = ProjectId.make(orchard);

      const { play, follow } = yield* openPage(
        AppRoute.LibraryItem({ params: { item: itemId(1) }, search: { project } }),
      );

      yield* play.expect(Locator.text("1 of 2")).toExist();
      yield* follow(link("Next item"));
      yield* play.expect(Locator.text("2 of 2")).toExist();
      assert.equal(
        play.root.get(link("Back to project")).attrs?.href,
        AppRoute.Project.href({ params: { projectId: orchard }, search: { tab: "library" } }),
      );
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

const oldestFirst = (current: Preferences): Preferences => ({
  ...current,
  library: { ...current.library, sort: { by: "saved", descending: false } },
});

test(
  "an item opened from a project steps through its items in the order the Library is sorted",
  testEffect(() =>
    Effect.gen(function* () {
      const project = ProjectId.make(orchard);

      const { play, preferences, follow } = yield* openPage(
        AppRoute.LibraryItem({ params: { item: itemId(1) }, search: { project } }),
      );

      yield* SubscriptionRef.update(preferences.state, oldestFirst);

      yield* TestHost.settle;
      assert(play.root.all(Locator.text("2 of 2")).length > 0);
      yield* follow(link("Previous item"));
      assert(play.root.all(Locator.text("1 of 2")).length > 0);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an item reached from a project keeps its place after the Library changes",
  testEffect(() =>
    Effect.gen(function* () {
      const project = ProjectId.make(orchard);

      const { play, preferences, follow, visit, back } = yield* openPage(
        AppRoute.LibraryItem({ params: { item: itemId(2) }, search: { project } }),
      );

      yield* SubscriptionRef.update(preferences.state, oldestFirst);
      yield* TestHost.settle;
      yield* follow(link("Next item"));
      yield* play.click(button("History"));
      yield* follow(link(/Version 3/));
      yield* visit(AppRoute.Library.href());
      yield* play.type(searchBox, "lid");
      yield* TestClock.adjust("300 millis");
      yield* TestHost.settle;
      yield* back;
      assert(play.root.all(Locator.text("2 of 2")).length > 0);
      yield* back;
      assert(play.root.all(Locator.text("2 of 2")).length > 0);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "one address opens an exact version and another always opens the latest",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, follow, address } = yield* openPage(latest(1));
      yield* play.expect(Locator.text("Version 7")).toExist();
      yield* play.click(button("History"));
      yield* follow(link(/Version 3/));
      const exact = AppRoute.LibraryVersion.href({ params: { item: itemId(1), version: 3 } });
      assert.equal(address(), exact);
      yield* play.expect(Locator.text("Version 3")).toExist();
      yield* follow(link("View latest"));
      assert.equal(address(), `/library/${itemId(1)}`);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "nothing from the last item can be opened or downloaded while the next one loads",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, follow } = yield* openPage(latest(1));
      const target = (name: string) => play.root.query(link(name))?.attrs?.href;
      assert.equal(target("Download"), `/library-files/${itemId(1)}/7/lid.stl?download`);
      yield* hub.answering.close;
      yield* follow(link("Next item"));

      const addresses = ["Download", "Previous item", "Next item"].map(target);
      assert.deepEqual(addresses, [undefined, undefined, undefined]);

      yield* hub.answering.open;
      yield* TestHost.settle;
      assert.equal(target("Download"), `/library-files/${itemId(2)}/2/report.md?download`);
      assert.equal(target("Previous item"), `/library/${itemId(1)}`);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a list that couldn't refresh catches up by itself soon after the hub can answer again",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub } = yield* openPage(AppRoute.Library(), {
        items: orchardItems.slice(1),
      });

      yield* TestHost.setVisible(false);
      yield* Ref.set(hub.items, orchardItems);
      yield* Ref.set(hub.interrupted, true);
      yield* TestHost.setVisible(true);
      yield* TestHost.settle;
      assert.equal(play.root.query(link("Connector lid")), undefined);

      yield* Ref.set(hub.interrupted, false);
      yield* TestClock.adjust("30 seconds");
      yield* TestHost.settle;
      assert(play.root.query(link("Connector lid")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an item deleted while it's open stays gone when the next check fails",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub } = yield* openPage(latest(2));
      yield* play.expect(link("Download")).toExist();
      yield* Ref.set(hub.items, orchardItems.slice(2));
      yield* TestClock.adjust("30 seconds");
      yield* TestHost.settle;
      yield* play.expect(Locator.text("This item may have been deleted")).toExist();
      assert.equal(play.root.all(link("Download")).length, 0);

      yield* Ref.set(hub.interrupted, true);
      yield* TestClock.adjust("30 seconds");
      yield* TestHost.settle;
      yield* play.expect(Locator.text("This item may have been deleted")).toExist();
      assert.equal(play.root.all(link("Download")).length, 0);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a new item appears in Recent on refresh",
  testEffect(() =>
    Effect.gen(function* () {
      const sameProject = orchardItems.map((item) => ({ ...item, project: orchard }));

      const { play, hub } = yield* openPage(AppRoute.Library(), {
        items: sameProject.slice(1),
        pageSize: 2,
      });

      yield* TestHost.settle;
      yield* play.expect(link("Site photos")).toExist();

      yield* Ref.set(hub.items, sameProject);
      yield* TestClock.adjust("30 seconds");
      yield* TestHost.settle;
      assert.equal(play.root.query(link("Connector lid")), undefined);

      yield* TestClock.adjust("5 minutes");
      yield* TestHost.settle;
      yield* play.expect(link("Connector lid")).toExist();
      assert.equal(play.root.all(link("Site photos")).length, 1);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a finished search isn't repeated on a timer",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub } = yield* openPage(AppRoute.Library());
      yield* play.type(searchBox, "pump");
      yield* TestClock.adjust("300 millis");
      yield* TestHost.settle;
      const searches = () => hub.listed.filter(({ text }) => text === "pump").length;
      assert.equal(searches(), 1);
      yield* TestClock.adjust("5 minutes");
      yield* TestHost.settle;
      assert.equal(searches(), 1);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "the list refreshes when you return to a search",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, follow } = yield* openPage(AppRoute.Library());
      yield* play.type(searchBox, "pump");
      yield* TestClock.adjust("300 millis");
      yield* TestHost.settle;
      yield* follow(link("Pump report"));

      yield* Ref.set(hub.items, [
        ...orchardItems,
        savedItem(5, { title: "Pump photo", kind: "image", files: [savedFile("pump.png")] }),
      ]);

      yield* TestClock.adjust("60 seconds");
      yield* follow(link("Back to the Library"));
      const listed = play.root.all(link(/^Pump/)).length;
      assert.equal(listed, 2);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a version that no longer exists offers the latest, and a deleted item offers the Library",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, follow, address } = yield* openPage(
        AppRoute.LibraryVersion({ params: { item: itemId(1), version: 40 } }),
      );

      yield* play.expect(HtmlLocator.role("alert")).toExist();
      yield* Ref.set(hub.items, orchardItems.slice(1));
      yield* follow(link("Open the latest version"));
      yield* play.expect(Locator.text("This item may have been deleted")).toExist();
      yield* follow(Locator.text("Back to the Library"));
      yield* play.expect(link("Pump report")).toExist();
      assert.equal(address(), "/library");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

const marked = Locator.attr("data-changed");

const twoReports = () => {
  const [first] = twoVersions;

  return {
    items: twoVersions,
    text: (address: string) =>
      address.includes("/3/")
        ? "# Pumps\n\n![Flow](charts/flow.png)\n\nThe spare pump is broken."
        : "# Pumps\n\n![Flow](charts/flow.png)\n\nThe spare pump works.",
    newer: withVersion(first, [
      savedFile("report.md", 2_400, "3"),
      savedFile("charts/flow.png"),
      savedFile("order.txt"),
    ]),
  };
};

test(
  "an open item follows a new version, says who saved it and marks only what changed",
  testEffect(() =>
    Effect.gen(function* () {
      const { items, text, newer } = twoReports();
      const { play, change } = yield* openPage(latest(1), { items, text });
      const picture = play.root.get(HtmlLocator.role("img", { name: "Flow" })).attrs?.src;
      yield* play.expect(Locator.text("The spare pump works.")).toExist();
      yield* play.expect(marked).toHaveCount(0);

      yield* change([newer]);
      yield* play.expect(Locator.text("· Version 3")).toExist();
      yield* play.expect(marked).toHaveCount(1);
      assert.equal(Locator.textOf(play.root.get(marked)), "The spare pump is broken.");
      assert.equal(play.root.get(HtmlLocator.role("img", { name: "Flow" })).attrs?.src, picture);

      yield* play.expect(button(/^Updated by Codex/u)).toExist();
      const announced = Locator.text("Updated to version 3 by Codex", { exact: true });
      yield* play.expect(announced).toExist();
      yield* TestClock.adjust("10 seconds");
      yield* TestHost.settle;
      yield* play.expect(announced).toHaveCount(0);
      yield* play.expect(button(/^Updated by Codex/u)).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

for (const path of ["report.md", "order.txt"]) {
  test(
    `when a new version of ${path} can't be read, the last one stays, says so and can be retried`,
    testEffect(() =>
      Effect.gen(function* () {
        const { items, newer } = twoReports();
        const [text, chart] = newer.files;
        assert(chart);
        let reachable = false;

        const { play, change } = yield* openPage(
          AppRoute.LibraryItem({ params: { item: itemId(1) }, search: { file: path } }),
          {
            items,
            text: (address) =>
              address.includes("/3/") ? (reachable ? "Works again." : null) : "Works.",
          },
        );

        yield* play.expect(Locator.text("Works.")).toExist();
        yield* change([{ ...newer, files: [text, chart, savedFile("order.txt", 2_400, "3")] }]);
        yield* play.expect(Locator.text("Works.")).toExist();
        yield* play
          .expect(Locator.text("Couldn’t refresh this file. It may be out of date."))
          .toExist();

        reachable = true;
        yield* play.click(button("Try again"));
        yield* TestHost.settle;
        yield* play.expect(Locator.text("Works again.")).toExist();
        yield* play.expect(button("Try again")).toHaveCount(0);
      }).pipe(Effect.provide(TestHost.layer())),
    ),
  );
}

test(
  "the last document stays while a newer version loads after one that couldn't be read",
  testEffect(() =>
    Effect.gen(function* () {
      const { items, newer } = twoReports();

      const { play, change } = yield* openPage(latest(1), {
        items,
        text: (address) => (address.includes("/3/") ? null : "Works."),
        unanswered: "/4/",
      });

      yield* change([newer]);
      yield* play.expect(button("Try again")).toExist();
      yield* change([withVersion(newer, [savedFile("report.md", 2_400, "4")])]);
      yield* play.expect(button("Try again")).toHaveCount(0);
      yield* play.expect(Locator.text("Works.")).toExist();
      assert.equal(play.root.all(Locator.text("Works.")).length, 1);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a change isn't offered again after opening another file and coming back",
  testEffect(() =>
    Effect.gen(function* () {
      const { items, text, newer } = twoReports();
      const { play, change, visit } = yield* openPage(latest(1), { items, text });

      const fileAddress = (file: string) =>
        AppRoute.LibraryItem.href({ params: { item: itemId(1) }, search: { file } });

      yield* change([newer]);
      yield* play.expect(button(/^Updated by Codex/u)).toExist();
      yield* visit(fileAddress("order.txt"));
      yield* visit(fileAddress("report.md"));
      yield* play.expect(marked).toHaveCount(0);
      assert.equal(play.root.all(button(/^Updated by Codex/u)).length, 0);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an item opened at one version stays there and offers the latest",
  testEffect(() =>
    Effect.gen(function* () {
      const { items, text, newer } = twoReports();
      const exact = AppRoute.LibraryVersion({ params: { item: itemId(1), version: 2 } });
      const { play, change, follow, address } = yield* openPage(exact, { items, text });
      yield* play.expect(link("View latest")).toHaveCount(0);

      yield* change([newer]);
      yield* play.expect(Locator.text("The spare pump works.")).toExist();
      yield* play.expect(marked).toHaveCount(0);

      yield* follow(link("View latest"));
      yield* play.expect(Locator.text("The spare pump is broken.")).toExist();
      assert.equal(address(), `/library/${itemId(1)}`);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "every version has a link and a comparison in History, which closes once one is chosen",
  testEffect(() =>
    Effect.gen(function* () {
      const { newer } = twoReports();

      const { play, follow, address } = yield* openPage(latest(1), {
        items: [withVersion(withVersion(newer, newer.files), newer.files)],
      });

      const inHistory = Locator.inside(versionList);
      const rows = HtmlLocator.role("link", { name: /^Version/u }).pipe(inHistory);

      yield* play.expect(Locator.text("Latest")).toExist();
      yield* play.expect(versionList).toHaveCount(0);

      yield* play.click(button("History"));
      assert.equal(play.root.all(rows).length, 5);

      yield* follow(link(/^Version 4/u));
      yield* play.expect(versionList).toHaveCount(0);
      yield* play.expect(Locator.text("Older version")).toExist();

      yield* play.click(button("History"));
      yield* play
        .expect(Locator.attr("aria-current", "page").pipe(inHistory))
        .toHaveAttribute("href", address());

      yield* play.click(link(/^Version 4/u));
      yield* play.expect(versionList).toHaveCount(0);

      yield* play.click(button("History"));
      yield* follow(link("Compare version 2 with version 4"));
      assert.match(address(), /\/compare\?from=2&to=4$/u);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a saved document can't run its HTML or load anything from outside its version",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openPage(
        latest(1),
        report(
          [
            "<script>alert(1)</script>",
            "",
            '<img src="x" onerror="alert(1)">',
            "",
            "![Flow](charts/flow.png) ![Tracker](https://example.test/pixel.png)",
            "",
            "[Order](javascript:alert(1)) [Up](../../../rpc)",
          ].join("\n"),
        ),
      );

      const { root } = play;
      assert.equal(root.all(Locator.tag("script")).length, 0);
      const preview = HtmlLocator.role("region", { name: "Preview" });

      const sources = root
        .all(Locator.tag("img").pipe(Locator.inside(preview)))
        .map(({ attrs }) => attrs?.src);

      assert(sources.length > 0);
      assert(sources.every((source) => source === `/library-files/${itemId(1)}/2/charts/flow.png`));

      const addresses = root
        .all(HtmlLocator.role("link"))
        .map(({ attrs }) => new URL(String(attrs?.href), "https://dashboard.example.test"));

      assert(addresses.every(({ protocol }) => protocol === "https:"));
      assert(!addresses.some(({ pathname }) => pathname.endsWith("/rpc")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a document's headings can be linked to, and can't take an address the dashboard uses",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openPage(
        latest(1),
        report(
          "# Pump :frog:\n\n## The `lift`\n\n## The lift\n\n[Second](#the-lift-1) [Gone](#none)",
        ),
      );

      const { root } = play;

      assert.deepEqual(
        root
          .all(HtmlLocator.role("link", { name: /^Link to/ }))
          .map(({ attrs }) => [attrs?.["aria-label"], attrs?.href]),
        [
          ["Link to “Pump 🐸”", "#doc-pump-"],
          ["Link to “The lift”", "#doc-the-lift"],
          ["Link to “The lift”", "#doc-the-lift-1"],
        ],
      );
      assert.equal(root.get(link("Second")).attrs?.href, "#doc-the-lift-1");
      assert.equal(root.all(Locator.attr("id", "doc-the-lift-1")).length, 1);
      assert.equal(root.all(link("Gone")).length, 0);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a long document lists its headings, and a short one doesn't",
  testEffect(() =>
    Effect.gen(function* () {
      const headings = "# Pump\n\n## Lift\n\n## Flow\n\n## Power";
      const { play, hub, visit } = yield* openPage(latest(1), report(headings));

      yield* play.click(button("Contents"));
      yield* TestHost.settle;
      assert.deepEqual(play.root.all(link(/^(Pump|Lift|Flow|Power)$/)).map(Locator.textOf), [
        "Pump",
        "Lift",
        "Flow",
        "Power",
      ]);
      yield* play.click(link("Power"));
      yield* TestHost.settle;
      yield* play.expect(link("Power")).toBeAbsent();

      yield* Ref.set(hub.items, [
        savedItem(2, {
          title: "Pump note",
          kind: "document",
          files: [savedFile("report.md", 60)],
        }),
      ]);
      yield* visit(`/library/${itemId(2)}`);
      yield* play.expect(HtmlLocator.role("heading", { name: "Power" })).toExist();
      yield* play.expect(button("Contents")).toBeAbsent();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a link in a document opens the file saved beside it",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, address } = yield* openPage(latest(1), report("See [the order](order.txt)."));
      yield* play.click(button("the order"));
      yield* TestHost.settle;
      assert.equal(address(), `/library/${itemId(1)}?file=order.txt`);
      yield* play
        .expect(Locator.text(`Saved at /library-files/${itemId(1)}/2/order.txt`))
        .toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a long line after a short heading still shows",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openPage(latest(1), {
        text: "Readings\n" + "7 ".repeat(1000),
        items: [
          savedItem(1, {
            title: "Readings",
            kind: "document",
            files: [savedFile("report.md", 600 * 1024)],
          }),
        ],
      });

      yield* play.expect(Locator.text("7 7 7")).toExist();
      assert.equal(play.root.all(Locator.text("This is the first ")).length, 1);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

const website = {
  items: [
    savedItem(1, {
      title: "Brochure",
      kind: "website",
      files: [savedFile("index.html"), savedFile("prices.html")],
    }),
  ],
  text: "<h2>Orchard</h2>",
};

const pageFrame = Locator.tag("iframe");

test(
  "a web page opens in a frame without scripts, and its source is a button away",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openPage(latest(1), { ...website, page: savedPage("none") });

      const { attrs } = play.root.get(pageFrame);
      assert.equal(attrs?.src, "/library-pages/index.html");
      assert.equal(attrs?.sandbox, "");
      assert.equal(play.root.all(button("Enable scripts")).length, 0);

      yield* play.click(button("Show the source"));
      yield* play.expect(Locator.text("<h2>Orchard</h2>")).toExist();
      assert.equal(play.root.all(pageFrame).length, 0);

      yield* play.click(button(/^prices\.html/u));
      yield* TestHost.settle;
      yield* play.expect(pageFrame).toExist();

      yield* play.click(button("Show the source"));
      yield* play.click(button("Show the page"));
      yield* play.expect(pageFrame).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a CSV file opens as a table that sorts and shows a long file in parts, with its text a button away",
  testEffect(() =>
    Effect.gen(function* () {
      const beds = Array.from({ length: 600 }, (_, index) => `Bed ${index + 1},${index + 1}`);

      const { play } = yield* openPage(latest(1), {
        items: [
          savedItem(1, { title: "Watering", kind: "document", files: [savedFile("watering.csv")] }),
        ],
        text: () => `Bed,Litres\n"North, by the gate",0.5\n${beds.join("\n")}\n`,
      });

      const rows = () =>
        play.root.all(Locator.tag("tr").pipe(Locator.inside(Locator.tag("tbody"))));

      const firstRow = () => rows().slice(0, 1).map(Locator.textOf).join();
      const litres = HtmlLocator.role("columnheader", { name: "Litres" });

      yield* play.expect(Locator.text("North, by the gate")).toExist();
      assert.equal(rows().length, 500);
      yield* play.expect(Locator.text("500 of 601 rows")).toExist();

      yield* play.click(button("Litres"));
      assert.equal(play.root.get(litres).attrs?.["aria-sort"], "ascending");
      assert.equal(firstRow(), "North, by the gate0.5");
      yield* play.click(button("Litres"));
      assert.equal(play.root.get(litres).attrs?.["aria-sort"], "descending");
      assert.equal(firstRow(), "Bed 600600");
      yield* play.click(button("Litres"));
      assert.equal(play.root.get(litres).attrs?.["aria-sort"], undefined);
      assert.equal(firstRow(), "North, by the gate0.5");

      yield* play.click(button("Show more rows"));
      assert.equal(rows().length, 601);
      assert.equal(play.root.all(button("Show more rows")).length, 0);
      yield* play.click(button("Bed"));
      assert.equal(rows().length, 500);

      yield* play.click(button("Show the text"));
      yield* play.expect(Locator.tag("pre")).toExist();
      assert.equal(play.root.all(Locator.tag("table")).length, 0);
      yield* play.click(button("Show the table"));
      yield* play.expect(litres).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a change in a page's source is offered only while the source shows",
  testEffect(() =>
    Effect.gen(function* () {
      const files = (checksum: string) => [savedFile("index.html", 2_400, checksum)] as const;
      const item = savedItem(1, { title: "Brochure", kind: "website", files: files("1") });

      const { play, change } = yield* openPage(latest(1), {
        items: [item],
        text: (address) => (address.includes("/2/") ? "<p>New</p>" : "<p>Old</p>"),
        page: savedPage("none"),
      });

      yield* play.click(button("Show the source"));
      yield* play.expect(Locator.text("<p>Old</p>")).toExist();
      yield* change([withVersion(item, files("2"))]);
      yield* play.expect(button(/^Updated by/u)).toExist();
      yield* play.click(button("Show the page"));
      assert.equal(play.root.all(button(/^Updated by/u)).length, 0);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "enabling scripts saves the setting and opens the page again with them",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, preferences } = yield* openPage(latest(1), {
        ...website,
        page: ({ libraryScripts }) => savedPage(libraryScripts ? "on" : "off")(),
      });

      assert.equal(play.root.get(pageFrame).attrs?.sandbox, "");
      yield* play.click(button("Enable scripts"));
      yield* TestHost.settle;

      assert.deepEqual(yield* Queue.take(preferences.saves), { libraryScripts: true });
      assert.equal(play.root.get(pageFrame).attrs?.sandbox, "allow-scripts");
      assert.equal(play.root.all(button("Enable scripts")).length, 0);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a reloaded page can report new save failures after a conflict",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openPage(latest(1), { ...website, page: savedPage("on") });
      yield* play.fire(pageFrame, "load", {});
      yield* play.mounted(watchFrame, "Conflict");
      assert.equal(play.root.all(button("Load latest")).length, 1);
      yield* play.mounted(watchFrame, "Opened");
      assert.equal(play.root.all(button("Load latest")).length, 1);
      yield* play.mounted(watchFrame, "Failed");
      assert.equal(play.root.all(button("Load latest")).length, 0);
      yield* play.fire(pageFrame, "load", {});
      yield* play.expect(Locator.text("Couldn’t confirm a save")).toExist();
      yield* play.mounted(watchFrame, "Full");
      yield* play.expect(Locator.text("run out of space")).toExist();
      yield* play.mounted(watchFrame, "Conflict");
      yield* play.expect(Locator.text("Check what was saved")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a page that tries to open another site is replaced until the person goes back to it",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openPage(latest(1), { ...website, page: savedPage("none") });
      yield* play.fire(pageFrame, "load", {});
      yield* play.mounted(watchFrame, "Full");
      yield* play.expect(Locator.text("run out of space")).toExist();
      yield* play.mounted(watchFrame, "Blocked");
      assert.equal(play.root.all(pageFrame).length, 0);

      yield* play.click(button("Back to the page"));
      yield* play.expect(pageFrame).toExist();
      yield* play.expect(Locator.text("run out of space")).toBeAbsent();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a page on a hub without HTTPS says why it can't open and still gives its source",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openPage(latest(1), {
        ...website,
        page: () => SavedPage.cases.NeedsHttps.make({}),
      });

      yield* play.expect(Locator.text("https")).toExist();
      assert.equal(play.root.all(pageFrame).length, 0);
      yield* play.click(button("Show the source"));
      yield* play.expect(Locator.text("<h2>Orchard</h2>")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "shortened standalone text and Markdown link back to the Library",
  testEffect(() =>
    Effect.gen(function* () {
      const route = AppRoute.LibraryItem({
        params: { item: itemId(1) },
        search: { standalone: true },
      });

      for (const path of ["log.txt", "log.md"]) {
        const { play } = yield* openPage(route, {
          items: [
            savedItem(1, {
              title: "Survey log",
              kind: "document",
              files: [savedFile(path, 600_000)],
            }),
          ],
          text: "Readings collected at the harbour.",
        });

        assert.equal(play.root.get(link("Open in Library")).attrs?.href, `/library/${itemId(1)}`);
      }
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a standalone tab links back to the Library when the preview cannot open",
  testEffect(() =>
    Effect.gen(function* () {
      const route = AppRoute.LibraryItem({
        params: { item: itemId(1) },
        search: { standalone: true },
      });

      const source = yield* openPage(route, {
        ...website,
        page: () => SavedPage.cases.NeedsHttps.make({}),
      });

      assert.equal(
        source.play.root.get(link("Open in Library")).attrs?.href,
        `/library/${itemId(1)}`,
      );

      const binary = yield* openPage(route, {
        items: [
          savedItem(1, {
            title: "Measurements",
            kind: "file",
            files: [savedFile("measurements.bin")],
          }),
        ],
      });

      assert.equal(
        binary.play.root.get(link("Open in Library")).attrs?.href,
        `/library/${itemId(1)}`,
      );
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "trying a file again says so when it has gone missing",
  testEffect(() =>
    Effect.gen(function* () {
      const saved = (missing: boolean) => [
        savedItem(1, {
          title: "Pump report",
          kind: "document",
          files: [{ ...savedFile("report.md"), missing }],
        }),
      ];

      const { play, hub } = yield* openPage(latest(1), { items: saved(false), unreadable: true });
      yield* play.expect(button("Try again")).toExist();

      yield* Ref.set(hub.items, saved(true));
      yield* play.click(button("Try again"));
      yield* TestHost.settle;
      yield* play.expect(Locator.text("This file is missing")).toExist();
      assert.equal(play.root.all(button("Try again")).length, 0);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an image that failed while the files were unavailable comes back with them",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub } = yield* openPage(latest(1), {
        items: [savedItem(1, { title: "Shed", kind: "image", files: [savedFile("shed.jpg")] })],
      });

      const shown = HtmlLocator.role("img", { name: /^Shed/ });
      yield* play.fire(shown, "error");
      assert.equal(play.root.all(shown).length, 0);

      for (const unavailable of ["NotResponding", null] as const) {
        yield* Ref.set(hub.unavailable, unavailable);
        yield* TestClock.adjust("30 seconds");
        yield* TestHost.settle;
      }

      assert.equal(play.root.get(shown).attrs?.src, `/library-files/${itemId(1)}/1/shed.jpg`);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "choosing a gallery image again retries one that failed",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openPage(latest(4));
      const shown = HtmlLocator.role("img", { name: /^Site photos/ });
      yield* play.fire(shown, "error");
      assert.equal(play.root.all(shown).length, 0);

      for (const path of ["south.jpg", "north.jpg"]) {
        yield* play.click(button(`Show ${path}`));
        yield* TestHost.settle;
        const source = play.root.get(shown).attrs?.src;
        assert.equal(source, `/library-files/${itemId(4)}/1/${path}`);
      }
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "several files download together as the version on screen, unless one is missing or in a Git folder",
  testEffect(() =>
    Effect.gen(function* () {
      const all = link("Download all files");
      const [plan, notes] = [savedFile("plan.md"), savedFile("notes.md")];

      const opened = (files: Parameters<typeof withVersion>[1]) => {
        const first = savedItem(1, { title: "Tank", kind: "document", files: [plan, notes] });

        return openPage(latest(1), { items: [withVersion(first, files)] });
      };

      const { play } = yield* opened([plan, notes]);
      assert.equal(play.root.get(all).attrs?.href, `/library-files/${itemId(1)}/2`);

      for (const files of [
        [plan],
        [plan, { ...notes, missing: true }],
        [plan, savedFile(".git/config")],
      ] as const) {
        const { play: without } = yield* opened(files);
        yield* without.expect(link("Download")).toExist();
        assert.equal(without.root.all(all).length, 0);
      }
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an item's details stay readable while the files are unavailable",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub } = yield* openPage(latest(2), { text: "# Pump report" });
      yield* Ref.set(hub.unavailable, "NotFound");
      yield* TestClock.adjust("30 seconds");
      yield* TestHost.settle;
      yield* play.expect(Locator.text("Preview unavailable")).toExist();
      const session = play.root.get(link("Which pump suits the orchard?")).attrs?.href;
      assert.match(String(session), /[?&]at=501\b/);
      assert.equal(play.root.get(link("Download")).attrs?.href, undefined);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "layout buttons change the layout and size together without losing other preferences",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, preferences } = yield* openPage(AppRoute.Library());
      const initial = (yield* SubscriptionRef.get(preferences.state)).library;

      for (const [name, layout, compact, smallTiles] of [
        ["Small grid", "grid", initial.compact, true],
        ["Regular", "list", false, true],
        ["Compact", "list", true, true],
        ["Big grid", "grid", true, false],
      ] as const) {
        yield* play.click(button(name));
        yield* TestHost.settle;
        yield* play.expect(button(name)).toHaveAttribute("aria-pressed", "true");
        yield* play.expect(HtmlLocator.role("dialog")).toBeAbsent();
        assert.deepEqual((yield* SubscriptionRef.get(preferences.state)).library, {
          ...initial,
          layout,
          compact,
          smallTiles,
        });
      }
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

const openUnsortedGrid = Effect.fnUntraced(function* () {
  const page = yield* openPage(AppRoute.Library({ search: { directory: itemId(999) } }));

  yield* SubscriptionRef.update(page.preferences.state, (saved) => ({
    ...saved,
    library: { ...saved.library, layout: "grid" as const },
  }));
  yield* TestHost.settle;

  return page;
});

const guides = AppRoute.Library.href({ search: { directory: itemId(998) } });

const sortBy = Locator.attr("aria-label", "Sort by");

test(
  "a grid sorts from the toolbar, inside a folder and at the top level",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, preferences, visit } = yield* openUnsortedGrid();

      const sort = Effect.map(
        SubscriptionRef.get(preferences.state),
        (saved) => saved.library.sort,
      );

      yield* play.expect(button(/^Sort by /)).toBeAbsent();
      yield* play.change(sortBy, "title");
      yield* TestHost.settle;
      assert.deepEqual(yield* sort, { by: "title", descending: false });
      yield* play.click(button("Sort descending"));
      yield* TestHost.settle;
      assert.deepEqual(yield* sort, { by: "title", descending: true });

      yield* visit(AppRoute.Library.href({ search: { browse: "folders" } }));
      yield* play.expect(link("Projects")).toExist();
      assert.equal(play.root.all(sortBy).length, 1);
      yield* play.click(button("Sort ascending"));
      yield* TestHost.settle;
      assert.deepEqual(yield* sort, { by: "title", descending: false });
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a grid of pinned archived files keeps its folder headings",
  testEffect(() =>
    Effect.gen(function* () {
      const items = [
        savedItem(2, {
          title: "Pump report",
          kind: "document",
          files: [savedFile("report.md")],
          folder: "Drawings",
          pinned: true,
        }),
      ];

      const { play, hub, preferences, change } = yield* openPage(
        AppRoute.Library({ search: { archived: true, pinned: true } }),
        { items },
      );

      yield* Ref.set(hub.archives, [archivedByAgent(itemId(2))]);
      yield* change(items);
      yield* SubscriptionRef.update(preferences.state, (saved) => ({
        ...saved,
        library: { ...saved.library, layout: "grid" as const },
      }));
      yield* TestHost.settle;

      yield* play.expect(link("Pump report")).toExist();
      const headings = HtmlLocator.role("heading", { level: 2 });

      yield* play.expect(headings).toHaveCount(1);
      yield* play.expect(headings).toHaveText("Orchard / Drawings");
      assert.equal(play.root.all(headings).length, 1);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a list sorts from its column headings, without a sort menu in the toolbar",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openPage(AppRoute.Library({ search: { directory: itemId(999) } }));

      yield* play.expect(button(/, sorted (ascending|descending)$/)).toExist();
      assert.equal(play.root.all(sortBy).length, 0);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a grid reloads its loaded pages when pinning moves the first page boundary",
  testEffect(() =>
    Effect.gen(function* () {
      const file = (index: number, title: string, pinned = false) =>
        savedItem(index, { title, kind: "document", pinned, files: [savedFile("note.md")] });

      const a = file(1, "Calibration");
      const b = file(2, "Depth chart");
      const c = file(3, "Tide table");

      const { play, preferences, change } = yield* openPage(
        AppRoute.Library({ search: { directory: itemId(999) } }),
        { items: [a, b, c], pageSize: 1 },
      );

      yield* SubscriptionRef.update(preferences.state, (saved) => ({
        ...saved,
        library: { ...saved.library, layout: "grid" as const },
      }));
      yield* TestHost.settle;
      yield* play.click(button("Show more"));
      yield* play.expect(link("Depth chart")).toExist();

      yield* change([a, b, file(3, "Tide table", true)]);
      yield* play.expect(link("Tide table")).toExist();
      yield* play.expect(link("Calibration")).toExist();
      yield* play.expect(link("Depth chart")).toBeAbsent();
      assert.equal(play.root.all(link("Tide table")).length, 1);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a folder's list keeps its later pages when an earlier file is added, and its rows when a refresh fails",
  testEffect(() =>
    Effect.gen(function* () {
      const file = (index: number, title: string) =>
        savedItem(index, { title, kind: "document", files: [savedFile("note.md")] });

      const saved = [file(2, "Depth chart"), file(3, "Site plan"), file(4, "Tide table")] as const;

      const { play, hub, preferences, change } = yield* openPage(
        AppRoute.Library({ search: { directory: itemId(999) } }),
        { items: saved, pageSize: 1 },
      );

      yield* SubscriptionRef.update(preferences.state, (kept) => ({
        ...kept,
        library: { ...kept.library, sort: { by: "title" as const, descending: false } },
      }));
      yield* TestHost.settle;
      yield* play.click(button("Show more"));
      yield* TestHost.settle;
      yield* play.click(button("Show more"));
      yield* TestHost.settle;
      yield* play.expect(link("Tide table")).toExist();

      yield* change([file(1, "Calibration"), ...saved]);
      yield* TestHost.settle;

      for (const title of ["Calibration", "Depth chart", "Site plan"]) {
        assert.equal(play.root.all(link(title)).length, 1);
      }

      yield* Ref.set(hub.interrupted, true);
      yield* change([file(1, "Calibration"), ...saved]);
      yield* TestHost.settle;
      yield* play.expect(link("Site plan")).toExist();
      yield* play
        .expect(Locator.text("Couldn’t refresh the file list. It may be out of date."))
        .toExist();

      yield* Ref.set(hub.interrupted, false);
      yield* TestClock.adjust("30 seconds");
      yield* TestHost.settle;
      yield* play.expect(Locator.text("Couldn’t refresh the file list.")).toBeAbsent();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a new search never lists later results of the one before",
  testEffect(() =>
    Effect.gen(function* () {
      const titles = ["Pump one", "Pump two", "Seed one", "Seed two"];

      const { play, hub } = yield* openPage(AppRoute.Library(), {
        pageSize: 1,
        items: titles.map((title, index) =>
          savedItem(index + 1, { title, kind: "document", files: [savedFile("note.md")] }),
        ),
      });

      const search = (text: string) =>
        play
          .type(searchBox, text)
          .pipe(Effect.andThen(TestClock.adjust("300 millis")), Effect.andThen(TestHost.settle));

      yield* search("pump");
      yield* play.click(button("Show more"));
      yield* TestHost.settle;
      assert.equal(play.root.all(link(/^Pump /u)).length, 2);

      yield* hub.laterPages.close;
      yield* search("seed");
      assert.equal(play.root.all(link(/^Seed /u)).length, 1);
      assert.equal(play.root.all(link(/^Pump /u)).length, 0);
      yield* hub.laterPages.open;
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

for (const layout of ["list", "grid"] as const) {
  test(
    `a ${layout} shows every page that was loaded as soon as you go back to it from a file`,
    testEffect(() =>
      Effect.gen(function* () {
        const { play, hub, preferences, follow, back, change } = yield* openPage(
          AppRoute.Library({ search: { directory: itemId(999) } }),
          { items: numberedNotes(1, 2, 3, 4), pageSize: 1 },
        );

        yield* sortByName(preferences, layout);
        yield* TestHost.settle;
        yield* play.click(button("Show more"));
        yield* TestHost.settle;
        yield* play.click(button("Show more"));
        yield* TestHost.settle;
        yield* follow(link("Note 3"));
        yield* play.expect(heading("Note 3")).toExist();
        yield* TestClock.adjust("10 minutes");

        yield* hub.answering.close;
        yield* back;

        const shown = () => play.root.all(link(/^Note /u)).map((row) => row.attrs?.href);

        const notes = (...indexes: number[]) =>
          indexes.map((index) => AppRoute.print(latest(index)));

        assert.deepEqual(shown(), notes(1, 2, 3));
        yield* hub.answering.open;
        yield* change(numberedNotes(0, 1, 2, 3, 4));
        yield* TestHost.settle;
        assert.deepEqual(shown(), notes(0, 1, 2));
      }).pipe(Effect.provide(TestHost.layer())),
    ),
  );
}

test(
  "a grid keeps its later files on screen while an added file reloads them",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, preferences, change } = yield* openPage(
        AppRoute.Library({ search: { directory: itemId(999) } }),
        { items: numberedNotes(2, 3, 4), pageSize: 1 },
      );

      const shown = () => play.root.all(link(/^Note /u)).map((row) => row.attrs?.href);
      const notes = (...indexes: number[]) => indexes.map((index) => AppRoute.print(latest(index)));

      yield* sortByName(preferences, "grid");
      yield* TestHost.settle;
      yield* play.click(button("Show more"));
      yield* TestHost.settle;
      yield* play.click(button("Show more"));
      yield* TestHost.settle;
      assert.deepEqual(shown(), notes(2, 3, 4));

      yield* hub.laterPages.close;
      yield* change(numberedNotes(1, 2, 3, 4));
      assert.deepEqual(shown(), notes(1, 3, 4));
      yield* hub.laterPages.open;
      yield* TestHost.settle;
      assert.deepEqual(shown(), notes(1, 2, 3));
      yield* play.expect(button("Show more")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "searches that share their first result never show each other's later ones",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub } = yield* openPage(AppRoute.Library(), {
        pageSize: 1,
        items: ["Pump seed", "Pump two", "Seed two"].map((title, index) =>
          savedItem(index + 1, { title, kind: "document", files: [savedFile("note.md")] }),
        ),
      });

      const search = (text: string) =>
        play
          .type(searchBox, text)
          .pipe(Effect.andThen(TestClock.adjust("300 millis")), Effect.andThen(TestHost.settle));

      yield* search("pump");
      yield* play.expect(link("Pump seed")).toExist();
      yield* play.click(button("Show more"));
      yield* TestHost.settle;
      yield* play.expect(link("Pump two")).toExist();

      yield* hub.answering.close;
      yield* search("seed");
      assert.equal(play.root.all(link("Pump two")).length, 1);
      assert.equal(play.root.all(link("Seed two")).length, 0);
      yield* hub.laterPages.close;
      yield* hub.answering.open;
      yield* TestHost.settle;
      assert.equal(play.root.all(link("Pump seed")).length, 1);
      assert.equal(play.root.all(link("Pump two")).length, 0);
      yield* hub.laterPages.open;
      yield* TestHost.settle;
      yield* play.expect(link("Seed two")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an expanded folder that couldn't refresh says its files may be out of date",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, change } = yield* openPage(
        AppRoute.Library({ search: { browse: "folders" } }),
      );

      const outdated = Locator.text("Couldn’t refresh the file list. It may be out of date.");
      yield* play.click(button("Show empty projects"));
      yield* play.click(button("Orchard"));
      yield* TestHost.settle;

      yield* Ref.set(hub.interrupted, true);
      yield* change(orchardItems);
      yield* play.expect(link("Pump report")).toExist();
      assert.equal(play.root.all(outdated).length, 1);

      yield* Ref.set(hub.interrupted, false);
      yield* play.click(button("Try again"));
      yield* TestHost.settle;
      yield* play.expect(outdated).toBeAbsent();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a link to a deleted folder says it may have been deleted",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openPage(AppRoute.Library({ search: { directory: erasedFolder } }));
      yield* play.expect(Locator.text("This folder may have been deleted.")).toExist();
      yield* play.expect(button("Try again")).toBeAbsent();
      assert.equal(play.root.all(Locator.text("Check your connection")).length, 0);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "the cached grid and its path stay together until the next folder arrives after a trip to Recent",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, visit, follow, back } = yield* openUnsortedGrid();
      yield* play.expect(link("Pump report")).toExist();
      yield* play.expect(link("Back to folders")).toExist();
      yield* follow(link("Recent"));
      yield* back;
      yield* hub.answering.close;
      yield* visit(guides);

      yield* play.expect(Locator.text("Opening folder…")).toExist();
      assert(play.root.all(Locator.text("Unsorted")).length > 0);
      assert(play.root.all(Locator.text("Pump report")).length > 0);
      yield* play.expect(Locator.text("Guides")).toBeAbsent();

      yield* hub.answering.open;
      yield* TestHost.settle;
      yield* play.expect(HtmlLocator.role("heading", { name: "Guides" })).toExist();
      yield* play.expect(link("Pump report")).toExist();
      yield* play.expect(Locator.text("Opening folder…")).toBeAbsent();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "going from a preview to a different folder never shows the grid from before the preview",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, visit, follow } = yield* openUnsortedGrid();
      yield* follow(link("Pump report"));
      yield* hub.answering.close;
      yield* visit(guides);

      assert.equal(play.root.all(Locator.text("Unsorted")).length, 0);
      yield* play.expect(Locator.text("Opening folder…")).toBeAbsent();
      yield* hub.answering.open;
      yield* TestHost.settle;
      yield* play.expect(HtmlLocator.role("heading", { name: "Guides" })).toExist();
      yield* play.expect(link("Back to folders")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "the phone list can preview and restore the saved grid without writing a preference to the hub",
  testEffect(() =>
    Effect.gen(function* () {
      yield* TestMediaQueries.set(phoneWidth, true);
      const { play, preferences } = yield* openPage(AppRoute.Library());
      yield* SubscriptionRef.update(preferences.state, (saved) => ({
        ...saved,
        library: { ...saved.library, layout: "grid" as const, smallTiles: true },
      }));
      yield* TestHost.settle;

      const tile = Locator.className("aspect-[5/3]");
      const details = HtmlLocator.role("switch", { name: "More details" });
      yield* play.expect(link("Pump report")).toExist();
      yield* play.expect(tile).toBeAbsent();
      yield* play.click(button("View options"));
      yield* play.expect(Locator.text("Small grid")).toBeAbsent();
      yield* play.click(details);
      yield* play.click(button("Preview"));
      yield* TestHost.settle;
      yield* play.expect(tile).toExist();
      yield* play.click(button("Back to options"));
      yield* play.click(button("Cancel"));
      yield* TestHost.settle;
      yield* play.expect(tile).toBeAbsent();

      yield* play.type(searchBox, "pump");
      yield* TestClock.adjust("300 millis");
      yield* TestHost.settle;
      yield* play.expect(link("Pump report")).toExist();
      yield* play.expect(tile).toBeAbsent();
      yield* TestMediaQueries.set(phoneWidth, false);
      yield* TestHost.settle;
      yield* play.expect(tile).toExist();
      yield* TestMediaQueries.set(phoneWidth, true);
      yield* TestHost.settle;
      yield* play.click(button("View options"));
      yield* play.click(details);
      yield* play.click(button("Show all"));
      yield* play.click(button("Hide all"));
      yield* play.click(details);
      yield* play.click(button("Preview"));
      yield* TestHost.settle;
      assert.contains(Locator.textOf(play.root.get(link("Pump report"))), "Orchard");
      yield* play.click(button("Back to options"));
      yield* play.click(button("Cancel"));
      yield* play.click(button("View options"));
      yield* play.click(details);
      yield* play.click(button("Apply"));
      yield* TestHost.settle;
      yield* play.expect(tile).toExist();
      assert.equal(yield* Queue.size(preferences.saves), 0);
    }).pipe(Effect.provide(Layer.merge(TestHost.layer(), TestMediaQueries.layer))),
  ),
);

for (const reset of [true, false]) {
  test(
    `the short phone list keeps hidden settings when ${reset ? "resetting the view" : "applying changes"}`,
    testEffect(() =>
      Effect.gen(function* () {
        yield* TestMediaQueries.set(phoneWidth, true);
        const { play, preferences } = yield* openPage(AppRoute.Library());
        yield* SubscriptionRef.update(preferences.state, (saved) => ({
          ...saved,
          library: { ...saved.library, sidebar: true, sections: "date" as const },
        }));
        yield* TestHost.settle;
        yield* play.click(button("View options"));

        if (reset) {
          yield* play.click(button("Reset view"));
        } else {
          const details = HtmlLocator.role("switch", { name: "More details" });
          yield* play.click(details);
          yield* play.click(Locator.text("Small grid"));
          yield* play.click(button("Show all"));
          yield* play.click(details);
          yield* play.expect(Locator.text("None")).toBeAbsent();
        }

        yield* play.click(button("Apply"));
        yield* TestHost.settle;

        if (reset) {
          assert.deepEqual(yield* Queue.take(preferences.saves), {
            library: { sections: "folder" },
          });
        } else {
          assert.equal(yield* Queue.size(preferences.saves), 0);
        }
      }).pipe(Effect.provide(Layer.merge(TestHost.layer(), TestMediaQueries.layer))),
    ),
  );
}

test(
  "previewing small tiles leaves the saved list alone until Apply",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, preferences } = yield* openPage(AppRoute.Library());
      yield* play.click(button("View options"));
      yield* play.click(Locator.text("Small grid"));
      yield* play.click(button("Preview"));
      yield* TestHost.settle;
      yield* play.expect(Locator.className("aspect-[5/3]")).toExist();
      assert.equal((yield* SubscriptionRef.get(preferences.state)).library.layout, "list");
      yield* play.click(button("Back to options"));
      yield* play.click(button("Cancel"));
      yield* play.expect(Locator.className("aspect-[5/3]")).toBeAbsent();
      yield* play.click(button("View options"));
      yield* play.click(Locator.text("Small grid"));
      yield* play.click(button("Apply"));
      yield* TestHost.settle;
      assert.equal((yield* SubscriptionRef.get(preferences.state)).library.smallTiles, true);
      assert.equal((yield* SubscriptionRef.get(preferences.state)).library.layout, "grid");
      yield* play.expect(Locator.className("aspect-[5/3]")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "moving the Files column keeps the order of other columns",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, preferences } = yield* openPage(
        AppRoute.Library({ search: { projects: [orchard] } }),
      );

      const files = button("Move Files");

      yield* SubscriptionRef.update(preferences.state, (saved) => ({
        ...saved,
        library: {
          ...saved.library,
          columnOrder: ["version", "project", "machine", "files", "size", "saved"] as const,
        },
      }));
      yield* TestHost.settle;

      yield* play.click(button("View options"));
      yield* play.expect(button("Move Project")).toBeAbsent();
      yield* play.click(files);
      yield* play.keydown(files, "Home");
      yield* play.click(files);
      yield* play.click(button("Apply"));
      yield* TestHost.settle;

      assert.deepEqual((yield* SubscriptionRef.get(preferences.state)).library.columnOrder, [
        "files",
        "version",
        "project",
        "machine",
        "size",
        "created",
        "saved",
      ]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

const inDialog = (name: string) => Locator.inside(HtmlLocator.role("dialog", { name }));

const chooseUpload = Effect.fnUntraced(function* (play: LibraryPage["play"]) {
  yield* play.click(button("Add"));
  yield* play.click(button("Upload files"));
});

const adding = inDialog("Upload files");
const addForm = Locator.tag("form").pipe(adding);
const fileInput = Locator.attr("aria-label", "Choose files");

function chosenFile(path: string, size: number) {
  const file = new File([], path.slice(path.lastIndexOf("/") + 1));

  return Object.defineProperties(file, {
    size: { value: size },
    webkitRelativePath: { value: path.includes("/") ? path : "" },
  });
}

test(
  "saving an item without a file moves to the file chooser, which says what's missing",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openPage(AppRoute.Library());
      yield* chooseUpload(play);
      yield* play.submit(addForm);
      yield* TestHost.settle;
      yield* play.expect(fileInput).toBeFocused();
      const chooser = play.root.get(fileInput).attrs;
      const problem = Locator.textOf(play.root.get(HtmlLocator.role("alert").pipe(adding)));
      assert.equal(problem, "Choose at least one file.");
      assert.equal(chooser?.["aria-invalid"], "true");
      assert(String(chooser?.["aria-describedby"]).split(" ").includes("add-item-problem"));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a file over the limit is refused by name before anything uploads",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, address } = yield* openPage(AppRoute.Library());
      yield* chooseUpload(play);

      yield* play.change(fileInput, {
        files: [chosenFile("survey.mov", 2_000_000_001), chosenFile("notes.md", 2_000_000_000)],
      });

      yield* play
        .expect(Locator.text("Too large. The maximum upload size is 2 GB.").pipe(adding))
        .toHaveCount(1);
      yield* play.submit(addForm);
      yield* TestHost.settle;
      assert.deepEqual(hub.saves, []);

      yield* play.click(button("Remove survey.mov"));
      yield* play.submit(addForm);
      yield* TestHost.settle;
      assert.equal(address(), `/library/${addedItem}`);
      yield* play.expect(HtmlLocator.role("heading", { name: "notes" })).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a chosen folder keeps its structure, names the item and leaves its hidden files out",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub } = yield* openPage(AppRoute.Library());
      yield* chooseUpload(play);
      yield* play.change(Locator.attr("aria-label", "Choose a folder"), {
        files: [
          chosenFile("site/index.html", 20),
          chosenFile("site/css/pond.css", 20),
          chosenFile("site/.git/config", 20),
        ],
      });
      yield* play.expect(Locator.text("Hidden files and folders were left out.")).toExist();
      yield* play.click(HtmlLocator.role("switch", { name: "Keep together in a new folder" }));
      yield* play.submit(addForm);
      yield* TestHost.settle;
      assert.deepEqual(
        hub.saves.map(({ to, files }) => ({ to, paths: files.map(({ path }) => path) })),
        [
          {
            to: { _tag: "New", title: "site", project: null },
            paths: ["index.html", "css/pond.css"],
          },
        ],
      );
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a dropped folder is saved once it has been read, after the loose files chosen since",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub } = yield* openPage(AppRoute.Library());
      yield* chooseUpload(play);

      const drop = play.drop(Locator.attr("id", "add-item-limit"), {
        files: [chosenFile("site", 0)],
      });

      const saved = () => hub.saves.map(({ files }) => files.map(({ path }) => path));
      const reading = Locator.text("Reading what you dropped…").pipe(adding);

      yield* play.change(fileInput, { files: [chosenFile("notes.md", 20)] });
      yield* drop;
      yield* drop;
      yield* play.mounted(droppedFiles, Option.none());
      yield* play.submit(addForm);
      yield* play.mounted(
        droppedFiles,
        Option.some(filesFromInput([chosenFile("site/README.md", 20)])),
      );
      yield* TestHost.settle;
      yield* play.expect(Locator.text("Couldn’t read what you dropped.").pipe(adding)).toExist();
      assert.deepEqual(saved(), []);

      yield* drop;
      yield* play.expect(reading).toExist();
      yield* play.mounted(
        droppedFiles,
        Option.some(filesFromInput([chosenFile("drawings/lid.stl", 20)])),
      );
      yield* play.expect(reading).toBeAbsent();
      yield* play.change(fileInput, { files: [chosenFile("brief.md", 20)] });
      yield* play.submit(addForm);
      yield* TestHost.settle;
      assert.deepEqual(saved(), [["notes.md", "brief.md", "drawings/lid.stl", "site/README.md"]]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a deleted project in the address doesn't stop an item being added",
  testEffect(() =>
    Effect.gen(function* () {
      const deleted = ProjectId.make("0196f1de-0000-7000-8000-00000000dead");

      const { play, hub, address } = yield* openPage(
        AppRoute.Library({ search: { projects: [deleted] } }),
      );

      yield* chooseUpload(play);
      yield* play.change(fileInput, { files: [chosenFile("notes.md", 20)] });
      yield* play.submit(addForm);
      yield* TestHost.settle;
      assert.deepEqual(
        hub.saves.map(({ to }) => to),
        [{ _tag: "New", title: "notes", project: null }],
      );
      assert.equal(address(), `/library/${addedItem}`);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an item added before the project list loads still goes to the filtered project",
  testEffect(() =>
    Effect.gen(function* () {
      const project = ProjectId.make(orchard);

      const { play, hub } = yield* openPage(AppRoute.Library({ search: { projects: [project] } }), {
        held: "WatchProjects",
      });

      yield* chooseUpload(play);

      yield* play.change(fileInput, { files: [chosenFile("notes.md", 20)] });
      yield* play.submit(addForm);
      yield* TestHost.settle;
      assert.deepEqual(
        hub.saves.map(({ to }) => to),
        [{ _tag: "New", title: "notes", project }],
      );
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

type LibraryPage = Effect.Success<ReturnType<typeof openPage>>;

const staysOpenWhileSaving = Effect.fnUntraced(function* <E>(
  { play, hub }: Pick<LibraryPage, "play" | "hub">,
  title: string,
  save: Effect.Effect<unknown, E>,
) {
  yield* hub.answering.close;
  yield* save;
  yield* play.expect(button("Cancel").pipe(inDialog(title))).toBeDisabled();
  yield* play.expect(button("Close").pipe(inDialog(title))).toBeAbsent();
  yield* hub.answering.open;
  yield* TestHost.settle;
});

test(
  "a file can be uploaded to an empty project",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub } = yield* openPage(AppRoute.Library());
      yield* chooseUpload(play);
      yield* play.change(fileInput, { files: [chosenFile("notes.md", 20)] });
      yield* play.change(Locator.attr("name", "location"), "project/" + orchard);
      yield* play.submit(addForm);
      yield* TestHost.settle;
      assert.deepEqual(
        hub.saves.map(({ to }) => to),
        [{ _tag: "New", title: "notes", project: orchard }],
      );
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
const editFile = Locator.tag("form").pipe(inDialog("Edit file"));
const location = Locator.attr("name", "location");

for (const folder of [null, "Guides"]) {
  test(
    `adding a file or folder selects the project ${folder ? "with a root folder" : "before its first save"}`,
    testEffect(() =>
      Effect.gen(function* () {
        const tab = AppRoute.Project({
          params: { projectId: orchard },
          search: { tab: "library" },
        });

        const { play } = yield* openPage(tab, {
          items: folder
            ? [
                savedItem(1, {
                  title: "Plan",
                  files: [savedFile("plan.md")],
                  kind: "document",
                  folder,
                }),
              ]
            : [],
        });

        for (const action of ["Upload files", "New folder"]) {
          yield* play.click(button("Add"));
          yield* play.click(button(action));
          yield* TestHost.settle;
          const selected = HtmlLocator.value(play.root.get(location));
          assert.equal(selected, folder ? itemId(998) : "project/" + orchard);
          yield* play.expect(Locator.attr("value", selected)).toExist();
          yield* play.click(button("Cancel"));
        }
      }).pipe(Effect.provide(TestHost.layer())),
    ),
  );
}

test(
  "a description shows in an item's details until it's removed",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub } = yield* openPage(latest(2));
      const description = Locator.attr("name", "description").pipe(inDialog("Edit file"));

      const shown = Locator.text("How the pump is fitted").pipe(
        Locator.inside(HtmlLocator.role("region", { name: "Details" })),
      );

      yield* play.expect(shown).toBeAbsent();
      yield* play.click(button("Edit details"));
      yield* play.type(description, "How the pump is fitted");
      yield* play.submit(editFile);
      yield* TestHost.settle;
      yield* play.expect(shown).toExist();

      yield* play.click(button("Edit details"));
      yield* play.type(description, "");
      yield* play.submit(editFile);
      yield* TestHost.settle;
      yield* play.expect(shown).toBeAbsent();
      assert.deepEqual(hub.edits, ["Describe", "Describe"]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "Undo changes covers a move saved with a new description",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub } = yield* openPage(latest(2), {
        items: [
          savedItem(2, {
            title: "Pump report",
            kind: "document",
            files: [savedFile("report.md")],
            folder: "Drawings",
          }),
        ],
      });

      yield* play.click(button("Edit details"));
      yield* play.type(
        Locator.attr("name", "description").pipe(inDialog("Edit file")),
        "Installation plan",
      );
      yield* play.change(location, itemId(998));
      yield* play.submit(editFile);
      yield* TestHost.settle;
      assert.deepEqual(hub.edits, ["Move", "Describe"]);
      yield* play.expect(button("Undo changes")).toExist();
      yield* play.expect(button("Undo move")).toBeAbsent();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "saved machine and folder filters still narrow the Library and stay within the project tab",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, play, visit, address } = yield* openPage(
        AppRoute.Library({ search: { machines: [MachineId.make(studio)] } }),
      );

      assert.deepEqual(hub.listed.at(-1)?.machines, [MachineId.make(studio)]);
      yield* play.click(button("Remove filter: Studio, machine"));
      yield* TestHost.settle;
      assert.equal(address(), "/library");
      yield* visit(
        AppRoute.Project.href({
          params: { projectId: orchard },
          search: { tab: "library", folders: ["Guides", "Drawings"] },
        }),
      );
      assert.deepEqual(hub.listed.at(-1)?.folders, ["Guides", "Drawings"]);
      assert.deepEqual(hub.listed.at(-1)?.projects, [orchard]);
      yield* play.expect(link("Pump report")).toBeAbsent();
      yield* play.click(button("Remove filter: Guides, folder"));
      yield* TestHost.settle;
      assert.deepEqual(hub.listed.at(-1)?.folders, ["Drawings"]);
      yield* play.click(button("Filters, 1 active"));
      yield* play.click(button("Clear all"));
      yield* TestHost.settle;
      assert.equal(
        address(),
        AppRoute.Project.href({ params: { projectId: orchard }, search: { tab: "library" } }),
      );
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "linked folders and machines stay removable even when missing and out of the Filters menu",
  testEffect(() =>
    Effect.gen(function* () {
      const known = MachineId.make(studio);
      const missing = MachineId.make(itemId(999));

      const { play, hub } = yield* openPage(
        AppRoute.Library({
          search: {
            folders: ["Guides/Missing", null],
            machines: [known, missing, null],
          },
        }),
      );

      yield* play.click(button("Filters, 5 active"));
      yield* play.expect(button("Type")).toExist();
      yield* play.expect(button(/^Folder(,|$)/)).toBeAbsent();
      yield* play.expect(button(/^Machine(,|$)/)).toBeAbsent();
      yield* play.click(button("Filters, 5 active"));
      yield* play.click(button("Remove filter: Unknown machine, machine"));
      yield* TestHost.settle;
      assert.deepEqual(hub.listed.at(-1)?.machines, [known, null]);
      yield* play.click(button("Remove filter: Guides/Missing, folder"));
      yield* TestHost.settle;
      assert.deepEqual(hub.listed.at(-1)?.folders, [null]);
      yield* play.expect(button("Remove filter: No project subfolder, folder")).toExist();
      yield* play.expect(button("Remove filter: No machine, machine")).toExist();
      yield* play.expect(button("Remove filter: Studio, machine")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a long nested folder still works in search, filters and Edit, and a safe move can be undone",
  testEffect(() =>
    Effect.gen(function* () {
      const folder = [
        "Drawings for the pond pump",
        "Second workshop",
        "Lids and connectors",
        "Checked before printing",
        "Final set",
      ].join("/");

      const { play, visit, follow, hub } = yield* openPage(AppRoute.Library(), {
        items: [
          savedItem(2, {
            title: "Pump report",
            kind: "document",
            files: [savedFile("report.md")],
            folder,
          }),
          savedItem(3, { title: "Pump notes", kind: "document", files: [savedFile("notes.md")] }),
        ],
      });

      yield* play.type(searchBox, "pump");
      yield* TestClock.adjust("300 millis");
      yield* TestHost.settle;
      yield* play.expect(link("Pump notes")).toExist();
      yield* play.expect(link("Pump report")).toExist();
      yield* visit(
        AppRoute.Library.href({
          search: { projects: [ProjectId.make(orchard)], folders: [folder] },
        }),
      );
      assert.deepEqual(hub.listed.at(-1)?.folders, [folder]);
      yield* play.expect(link("Pump notes")).toBeAbsent();
      yield* follow(link("Pump report"));
      yield* play.click(button("Edit details"));
      yield* play.change(location, itemId(998));
      yield* play.submit(editFile);
      yield* TestHost.settle;
      assert.equal(hub.moved.length, 1);
      assert.deepEqual(hub.undoPreviews, [true]);
      yield* play.click(button("Undo move"));
      yield* TestHost.settle;
      assert.deepEqual(hub.undoPreviews, [true, true, false]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a refused batch undo offers one move per item and checks access before each move",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, change } = yield* openPage(latest(2));
      const to = { folder: itemId(998), path: ["Orchard"] };

      yield* Ref.set(hub.undoRefusal, {
        _tag: "InAnotherProject",
        entries: [
          { id: itemId(2), name: "Pump report", project: "Orchard", to },
          { id: itemId(3), name: "Planting checklist", project: "Orchard", to },
        ],
      });
      yield* play.click(button("Edit details"));
      yield* play.change(location, "project/" + workshop);
      yield* play.submit(editFile);
      yield* TestHost.settle;
      yield* play.expect(button("Undo move")).toBeAbsent();
      const moveReport = button("Move back Pump report to Orchard");
      yield* play.click(moveReport);
      yield* TestHost.settle;
      assert.equal(HtmlLocator.value(play.root.get(location)), to.folder);
      yield* play.expect(Locator.text("Orchard team will gain access to ")).toExist();
      yield* play.click(button("Cancel").pipe(inDialog("Edit file")));
      assert.equal(hub.moved.length, 1);
      yield* play.click(moveReport);
      yield* TestHost.settle;
      yield* change(
        orchardItems.map((item) =>
          item.item === itemId(2) ? { ...item, title: "Updated report" } : item,
        ),
      );
      yield* play.submit(editFile);
      assert.deepEqual(hub.edits, ["Move", "Move"]);
      yield* TestHost.settle;
      yield* play.expect(moveReport).toBeAbsent();
      yield* play.click(button("Move back Planting checklist to Orchard"));
      yield* TestHost.settle;
      yield* play.expect(button("Move and share")).toExist();
      assert.equal(hub.moved.length, 2);
      yield* play.submit(editFile);
      yield* TestHost.settle;
      assert.deepEqual(hub.undoPreviews, [true]);
      assert.equal(hub.moved.length, 3);
      yield* play.expect(button(/Move back/)).toBeAbsent();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "Move back retries an interrupted preview or opening a file and keeps edits during a failed refresh",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, change } = yield* openPage(latest(2));

      yield* Ref.set(hub.undoRefusal, {
        _tag: "InAnotherProject",
        entries: [
          {
            id: itemId(3),
            name: "Planting checklist",
            project: "Orchard",
            to: { folder: itemId(998), path: ["Orchard"] },
          },
        ],
      });
      yield* play.click(button("Edit details"));
      yield* play.change(location, "project/" + workshop);
      yield* Ref.set(hub.interruptedMove, true);
      yield* play.submit(editFile);
      yield* TestHost.settle;
      yield* Ref.set(hub.interruptedMove, false);
      yield* play.click(button("Try again"));
      yield* TestHost.settle;
      yield* Ref.set(hub.interruptedMove, true);
      yield* play.click(button("Move back"));
      yield* TestHost.settle;
      yield* play
        .expect(Locator.text("Couldn't open this item. Check the Library and try again."))
        .toExist();
      yield* Ref.set(hub.interruptedMove, false);
      yield* play.click(button("Move back"));
      yield* TestHost.settle;
      const description = Locator.attr("name", "description").pipe(inDialog("Edit file"));
      yield* play.type(description, "Unfinished draft");
      yield* Ref.set(hub.interruptedMove, true);
      yield* change(orchardItems);
      assert.equal(HtmlLocator.value(play.root.get(description)), "Unfinished draft");
      yield* Ref.set(hub.interruptedMove, false);
      yield* change(orchardItems);
      assert.equal(HtmlLocator.value(play.root.get(description)), "Unfinished draft");
      yield* play.click(button("Cancel").pipe(inDialog("Edit file")));
      assert.equal(hub.moved.length, 1);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an undo that worked is confirmed by Try again after its reply is lost",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub } = yield* openPage(latest(2));
      yield* play.click(button("Edit details"));
      yield* play.change(location, "project/" + workshop);
      yield* play.submit(editFile);
      yield* TestHost.settle;

      yield* Ref.set(hub.undoReplyLost, true);
      yield* play.click(button("Undo move"));
      yield* TestHost.settle;
      yield* play.click(button("Try again"));
      yield* TestHost.settle;
      assert.deepEqual(hub.undoPreviews, [true, true, false, true, false]);
      yield* play.expect(button("Try again")).toBeAbsent();
      yield* play.expect(button("Dismiss")).toBeAbsent();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

for (const action of ["Unarchive", "Restore"] as const) {
  test(
    "Move back checks access before " + action + " and returns the item to its old folder",
    testEffect(() =>
      Effect.gen(function* () {
        const { play, hub } = yield* openPage(latest(2));
        const id = itemId(3);
        const to = { folder: itemId(998), path: ["Orchard"] };

        yield* Ref.set(hub.undoRefusal, {
          _tag: "InAnotherProject",
          entries: [{ id, name: "Planting checklist", project: "Orchard", to }],
        });

        if (action === "Unarchive") {
          yield* Ref.set(hub.archives, [archivedByAgent(id)]);
        } else {
          yield* Ref.set(hub.trashed, [{ item: id, version: null }]);
        }

        yield* play.click(button("Edit details"));
        yield* play.change(location, "project/" + workshop);
        yield* play.submit(editFile);
        yield* TestHost.settle;
        yield* play.click(button("Move back"));
        yield* TestHost.settle;
        assert.equal(HtmlLocator.value(play.root.get(location)), to.folder);
        yield* play.expect(Locator.text("Orchard team will gain access to ")).toExist();
        yield* play.click(button("Cancel").pipe(inDialog(action + " Planting checklist")));
        assert.deepEqual(hub.edits, ["Move"]);
        yield* play.click(button("Move back"));
        yield* TestHost.settle;
        yield* play.click(button(action + " and share"));
        yield* TestHost.settle;
        assert.deepEqual(hub.edits, ["Move", action]);
        yield* play.expect(button("Move back")).toBeAbsent();
      }).pipe(Effect.provide(TestHost.layer())),
    ),
  );
}

const versionForm = Locator.tag("form").pipe(inDialog("Add version"));

test(
  "a version added by hand joins its item, whichever version was open",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, address } = yield* openPage(
        AppRoute.LibraryVersion({ params: { item: itemId(1), version: 3 } }),
      );

      yield* play.click(button("History"));
      yield* play.click(button("Add version"));
      yield* play.change(fileInput, { files: [chosenFile("lid.stl", 20)] });
      yield* play.submit(versionForm);
      yield* TestHost.settle;

      assert.deepEqual(
        hub.saves.map(({ to }) => to),
        [{ _tag: "Version", item: itemId(1), expectedVersion: 7 }],
      );
      assert.equal(address(), `/library/${itemId(1)}`);
      yield* play.expect(Locator.text("· Version 8")).toExist();
      yield* play.expect(HtmlLocator.role("dialog")).toHaveCount(0);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a version added by hand is refused when a newer one was saved while the dialog was open",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub } = yield* openPage(latest(1));
      yield* play.click(button("History"));
      yield* play.click(button("Add version"));
      yield* play.change(fileInput, { files: [chosenFile("lid.stl", 20)] });

      yield* Ref.update(hub.items, (all) =>
        all.map((item) => (item.item === itemId(1) ? withVersion(item, item.files) : item)),
      );

      yield* TestClock.adjust("30 seconds");
      yield* TestHost.settle;
      yield* play.expect(Locator.text("· Version 8")).toExist();
      yield* play.submit(versionForm);
      yield* TestHost.settle;
      yield* play
        .expect(Locator.text("The latest version is now version 8.").pipe(inDialog("Add version")))
        .toExist();
      assert.deepEqual(hub.saves, []);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "leaving an item closes its Add version dialog, which stays closed when you return",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, visit } = yield* openPage(latest(1));
      yield* visit(AppRoute.print(latest(2)));
      yield* play.click(button("History"));
      yield* play.click(button("Add version"));
      yield* play.expect(versionForm).toExist();
      yield* visit(AppRoute.print(latest(1)));
      yield* play.expect(Locator.text("Version 7")).toExist();
      assert(!play.root.query(HtmlLocator.role("dialog")));
      yield* visit(AppRoute.print(latest(2)));
      yield* play.expect(Locator.text("Version 2")).toExist();
      assert(!play.root.query(HtmlLocator.role("dialog")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "adding a version by hand asks for the whole folder, only for an item that has folders",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, visit } = yield* openPage(latest(2));
      const wholeFolder = Locator.text("Choose the whole folder").pipe(inDialog("Add version"));
      yield* play.click(button("History"));
      yield* play.click(button("Add version"));
      assert(play.root.query(wholeFolder));
      yield* visit(AppRoute.print(latest(1)));
      yield* play.click(button("History"));
      yield* play.click(button("Add version"));
      assert(play.root.query(versionForm));
      assert(!play.root.query(wholeFolder));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

const startInterruptedUpload = Effect.gen(function* () {
  const page = yield* openPage(AppRoute.Library());
  yield* chooseUpload(page.play);
  yield* page.play.change(fileInput, {
    files: [chosenFile("report.md", 2_000), chosenFile("flow.png", 4_000)],
  });
  yield* Ref.set(page.hub.failing, ["flow.png"]);
  yield* page.play.submit(addForm);
  yield* TestHost.settle;

  return page;
});

test(
  "an interrupted upload carries on by itself when the connection returns",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, address } = yield* startInterruptedUpload;
      yield* TestClock.adjust("5 minutes");
      yield* TestHost.settle;
      yield* play.expect(Locator.text("Trying again").pipe(adding)).toExist();
      assert(hub.saves.length > 7);
      assert.equal(address(), "/library");

      yield* Ref.set(hub.failing, []);
      yield* TestClock.adjust("1 minute");
      yield* TestHost.settle;
      assert.equal(address(), `/library/${addedItem}`);
      assert.equal(new Set(hub.saves.map(({ save }) => save)).size, 1);
      assert.deepEqual(hub.cancelled, []);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an upload the hub finished during a reconnect opens the item it saved",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, address } = yield* startInterruptedUpload;
      yield* TestClock.adjust("31 seconds");
      yield* Ref.set(hub.publishedMeanwhile, true);
      yield* Ref.set(hub.failing, []);
      yield* TestClock.adjust("32 seconds");
      yield* TestHost.settle;
      assert.equal(address(), `/library/${addedItem}`);
      assert.deepEqual(hub.cancelled, []);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "cancelling an interrupted upload leaves nothing waiting on the hub",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub } = yield* startInterruptedUpload;
      yield* TestClock.adjust("5 minutes");
      yield* TestHost.settle;
      yield* play.click(button("Cancel upload"));
      yield* TestHost.settle;
      yield* play.expect(HtmlLocator.role("dialog", { name: "Upload files" })).toHaveCount(0);
      assert.deepEqual(hub.cancelled, [...new Set(hub.saves.map(({ save }) => save))]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an expired upload stops reconnecting and adding again starts afresh",
  testEffect(() =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.UTC(2026, 8, 2, 5, 59, 50));
      const { play, hub, address } = yield* startInterruptedUpload;
      yield* TestClock.adjust("20 seconds");
      yield* TestHost.settle;
      yield* play.expect(HtmlLocator.role("alert").pipe(adding)).toExist();
      assert.equal(hub.cancelled.length, 1);

      yield* Ref.set(hub.failing, []);
      yield* play.submit(addForm);
      yield* TestHost.settle;
      assert.equal(address(), `/library/${addedItem}`);
      assert.notEqual(hub.saves.at(-1)?.save, hub.cancelled[0]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "two files with the same name both stay in the list until one is removed",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, address } = yield* openPage(AppRoute.Library());
      yield* chooseUpload(play);
      yield* play.change(fileInput, { files: [chosenFile("survey.pdf", 2_000)] });
      yield* play.change(fileInput, { files: [chosenFile("SURVEY.pdf", 4_000)] });
      yield* play.expect(Locator.text("same name").pipe(adding)).toHaveCount(1);
      yield* play.submit(addForm);
      yield* TestHost.settle;
      assert.deepEqual(hub.saves, []);

      yield* play.click(button("Remove survey.pdf"));
      yield* play.submit(addForm);
      yield* TestHost.settle;
      assert.equal(address(), `/library/${addedItem}`);
      assert.deepEqual(hub.saves[0]?.files, [{ path: "SURVEY.pdf", size: 4_000 }]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "deleting the version you opened shows the latest, and Undo brings it back",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, address } = yield* openPage(
        AppRoute.LibraryVersion({ params: { item: itemId(1), version: 3 } }),
      );

      yield* play.click(button("More actions"));
      yield* play.click(button("Move version 3 to the trash"));
      yield* TestHost.settle;
      assert.equal(address(), `/library/${itemId(1)}`);
      yield* play.expect(link("Download")).toExist();
      assert.deepEqual(yield* Ref.get(hub.trashed), [{ item: itemId(1), version: 3 }]);

      yield* play.click(button("Undo"));
      yield* TestHost.settle;
      yield* play.expect(button("Undo")).toHaveCount(0);
      assert.deepEqual(yield* Ref.get(hub.trashed), []);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "deleting a version of an archived item still says the item is archived",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub } = yield* openPage(
        AppRoute.LibraryVersion({ params: { item: itemId(1), version: 3 } }),
      );

      yield* Ref.set(hub.archives, [archivedByAgent(itemId(1), { reason: "The lid changed." })]);

      yield* play.click(button("More actions"));
      yield* play.click(button("Move version 3 to the trash"));
      yield* TestHost.settle;
      yield* play.expect(button("Undo")).toExist();
      yield* play.expect(Locator.text("The lid changed.")).toExist();
      yield* play.click(button("History"));
      yield* play.expect(versionList).toExist();
      yield* play.expect(button("Add version")).toHaveCount(0);
      assert.deepEqual(yield* Ref.get(hub.trashed), [{ item: itemId(1), version: 3 }]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

for (const { place, version } of [
  { place: "an older", version: 3 },
  { place: "the newest", version: 7 },
]) {
  test(
    `${place} version opens from its own address once deleted, and can be restored there`,
    testEffect(() =>
      Effect.gen(function* () {
        const { play, hub, visit } = yield* openPage(latest(2));
        yield* Ref.set(hub.trashed, [{ item: itemId(1), version }]);
        yield* visit(AppRoute.LibraryVersion.href({ params: { item: itemId(1), version } }));
        yield* play.expect(Locator.text(`· Version ${version}`)).toExist();
        yield* play.expect(link("View latest")).toExist();
        yield* play.expect(Locator.text(`Version ${version} is in the `)).toExist();
        yield* play.expect(button(/^Delete/u)).toHaveCount(0);

        yield* play.click(button("Restore"));
        yield* TestHost.settle;
        assert.deepEqual(yield* Ref.get(hub.trashed), []);
        yield* play.click(button("More actions"));
        yield* play.expect(button(`Move version ${version} to the trash`)).toExist();
      }).pipe(Effect.provide(TestHost.layer())),
    ),
  );
}

test(
  "restoring a version from its page checks access again before sharing",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, visit } = yield* openPage(latest(2));
      const target = { item: itemId(1), version: 3 };

      yield* Ref.set(hub.trashed, [target]);
      yield* Ref.set(hub.versionReader, { client: itemId(14), label: "Orchard team" });
      yield* visit(AppRoute.LibraryVersion.href({ params: target }));
      yield* play.click(button("Restore"));
      yield* TestHost.settle;
      yield* play.expect(Locator.text("Orchard team will gain access to ")).toExist();
      yield* Ref.set(hub.versionReader, { client: itemId(15), label: "Workshop team" });
      yield* play.click(button("Restore and share"));
      yield* TestHost.settle;
      yield* play.expect(Locator.text("Workshop team will gain access to ")).toExist();
      assert.deepEqual(yield* Ref.get(hub.trashed), [target]);
      yield* play.click(button("Restore and share"));
      yield* TestHost.settle;
      assert.deepEqual(yield* Ref.get(hub.trashed), []);
      assert.deepEqual(hub.edits, ["Restore"]);
      yield* play.click(button("More actions"));
      yield* play.expect(button("Move version 3 to the trash")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "leaving a trashed version dismisses its restore confirmation",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, visit } = yield* openPage(latest(2));
      const target = { item: itemId(1), version: 3 };

      yield* Ref.set(hub.trashed, [target]);
      yield* Ref.set(hub.versionReader, { client: itemId(14), label: "Orchard team" });
      yield* visit(AppRoute.LibraryVersion.href({ params: target }));
      yield* play.click(button("Restore"));
      yield* TestHost.settle;
      yield* play.expect(button("Restore and share")).toExist();
      yield* visit(AppRoute.print(latest(1)));
      yield* play.expect(button("Restore and share")).toBeAbsent();
      assert.deepEqual(yield* Ref.get(hub.trashed), [target]);
      assert.deepEqual(hub.edits, []);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

const replacementBox = HtmlLocator.role("combobox", { name: "Replaced by (optional)" });

test(
  "the archive dialog closes for good once someone else archives the item",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, change } = yield* openPage(latest(2));
      const dialog = HtmlLocator.role("dialog", { name: "Archive item" });

      yield* play.click(button("More actions"));
      yield* play.click(button("Archive item"));
      yield* TestHost.settle;
      yield* play.expect(dialog).toExist();

      yield* Ref.set(hub.archives, [archivedByAgent(itemId(2), { reason: "Out of date." })]);
      yield* change(orchardItems);
      yield* play.expect(Locator.text("Out of date.")).toExist();
      yield* play.expect(dialog).toBeAbsent();

      yield* Ref.set(hub.archives, []);
      yield* change(orchardItems);
      yield* play.expect(Locator.text("Out of date.")).toBeAbsent();
      yield* play.expect(dialog).toBeAbsent();
      assert.deepEqual(yield* Ref.get(hub.archives), []);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "the menu stays open while an item moves to the Trash",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub } = yield* openPage(latest(2));
      const move = button("Move item to the trash");

      yield* play.click(button("More actions"));
      yield* hub.answering.close;
      yield* play.click(move);
      yield* TestHost.settle;
      yield* play.expect(move).toHaveAttribute("aria-disabled", "true");

      yield* hub.answering.open;
      yield* TestHost.settle;
      yield* play.expect(move).toBeAbsent();
      assert.deepEqual(yield* Ref.get(hub.trashed), [{ item: itemId(2), version: null }]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "archiving an item with a replacement says so on the item and leaves the list until it's restored",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, visit } = yield* openPage(latest(2));
      yield* play.click(button("More actions"));
      yield* play.click(button("Archive item"));
      yield* TestHost.settle;
      const archiving = inDialog("Archive item");

      yield* play.type(replacementBox, "Connector");
      yield* play.keydown(replacementBox, "Enter");
      yield* play.expectIgnored();
      yield* play.expect(replacementBox).toHaveValue("Connector");
      yield* TestClock.adjust("300 millis");
      yield* TestHost.settle;
      yield* play.click(button("Archive item").pipe(archiving));
      yield* TestHost.settle;
      yield* play.expect(Locator.text("Choose the replacement from the list")).toExist();
      yield* play.expect(replacementBox).toHaveAttribute("aria-invalid", "true");
      yield* play.expect(replacementBox).toBeFocused();
      assert.deepEqual(yield* Ref.get(hub.archives), []);

      yield* play.click(HtmlLocator.role("option", { name: /Connector lid/u }));
      yield* TestHost.settle;
      yield* play.type(HtmlLocator.role("textbox", { name: "Reason (optional)" }), "Wrong pump. ");
      yield* staysOpenWhileSaving(
        { play, hub },
        "Archive item",
        play.click(button("Archive item").pipe(archiving)),
      );

      assert.deepEqual(yield* Ref.get(hub.archives), [
        { item: itemId(2), reason: "Wrong pump.", replacement: itemId(1), by: null },
      ]);
      yield* play.expect(Locator.text("Archived.")).toExist();
      yield* play.expect(Locator.text("Wrong pump.")).toExist();
      assert.equal(
        play.root.get(link("Connector lid")).attrs?.href,
        AppRoute.LibraryItem.href({ params: { item: itemId(1) } }),
      );
      yield* play.click(button("History"));
      yield* play.expect(versionList).toExist();
      yield* play.expect(button("Add version")).toHaveCount(0);

      yield* visit("/library");
      yield* play.expect(link("Pump report")).toHaveCount(0);

      yield* visit(AppRoute.print(latest(2)));
      yield* play.click(button("Restore"));
      yield* TestHost.settle;
      yield* play.expect(Locator.text("Archived.")).toHaveCount(0);
      yield* visit("/library");
      yield* play.expect(link("Pump report")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a search that also matches archived items offers them, in the Library and in a project",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, visit, address, change } = yield* openPage(AppRoute.Library());
      yield* Ref.set(hub.archives, [
        archivedByAgent(itemId(2), { replacement: itemId(1) }),
        archivedByAgent(itemId(1), { reason: "The connector changed." }),
      ]);
      yield* change(orchardItems);
      yield* play.expect(button(/archived item/u)).toHaveCount(0);

      yield* play.type(searchBox, "pump");
      yield* TestClock.adjust("300 millis");
      yield* TestHost.settle;
      yield* play.expect(Locator.text("No matches.")).toExist();
      yield* play.click(button("Show 1 archived item"));
      yield* TestHost.settle;
      assert.equal(address(), "/library?archived=true");
      yield* play.expect(link("Folders").pipe(inTabs)).toHaveAttribute("aria-current", "page");
      yield* play.expect(heading("Archive")).toExist();
      yield* play.expect(link("Pump report")).toExist();
      yield* play.expect(link("Connector lid")).toBeAbsent();
      yield* play.expect(Locator.text("Replaced by Connector lid")).toExist();
      yield* play.type(shelfSearch("Archive"), "");
      yield* TestClock.adjust("300 millis");
      yield* TestHost.settle;
      assert.equal(address(), "/library?archived=true");
      yield* play.expect(link("Connector lid")).toExist();

      yield* visit(
        AppRoute.Project.href({
          params: { projectId: ProjectId.make(orchard) },
          search: { tab: "library", archived: true },
        }),
      );
      yield* play.expect(link("Connector lid")).toExist();
      yield* play.expect(link("Planting checklist")).toHaveCount(0);
      yield* visit(
        AppRoute.Project.href({
          params: { projectId: ProjectId.make(orchard) },
          search: { tab: "library" },
        }),
      );
      yield* TestHost.settle;
      yield* play.expect(link("Connector lid")).toHaveCount(0);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

const foldersPage = AppRoute.Library({ search: { browse: "folders" } });

test(
  "Archive and Trash are folders at the end of Folders while they hold something, and never show in Recent",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, visit, follow, change, address } = yield* openPage(AppRoute.Library());

      yield* visit("/library?browse=folders");
      yield* play.expect(link("Archive")).toBeAbsent();
      yield* play.expect(link("Trash")).toBeAbsent();

      yield* Ref.set(hub.archives, [archivedByAgent(itemId(2))]);
      yield* Ref.set(hub.trashed, [
        { item: itemId(1), version: null },
        { item: itemId(3), version: 1 },
      ]);
      yield* change(orchardItems);
      yield* play.expect(link("Archive")).toExist();
      yield* play.expect(Locator.text("1 item")).toExist();
      yield* play.expect(Locator.text("2 items")).toExist();

      yield* follow(link("Trash"));
      assert.equal(address(), "/library?browse=trash");
      yield* play.expect(heading("Trash")).toExist();
      yield* play.expect(link("Folders").pipe(inTabs)).toHaveAttribute("aria-current", "page");
      yield* play.expect(link("Connector lid")).toExist();
      yield* play.expect(link("Planting checklist · Version 1")).toExist();
      yield* play.expect(button("Add")).toBeAbsent();

      yield* follow(link("Back to folders"));
      assert.equal(address(), "/library?browse=folders");

      yield* follow(link("Archive"));
      assert.equal(address(), "/library?archived=true");
      yield* play.expect(heading("Archive")).toExist();
      yield* play.expect(link("Pump report")).toExist();

      yield* visit("/library");
      yield* play.expect(link("Archive")).toBeAbsent();
      yield* play.expect(link("Trash")).toBeAbsent();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

const openMenu = (play: LibraryPage["play"], name: string) =>
  play.fire(button("Actions for " + name), "contextmenu", { clientX: 20, clientY: 20, button: 2 });

test(
  "restoring a file from an archived folder says the folder stays archived and asks for another",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, change } = yield* openPage(
        AppRoute.Library({ search: { archived: true } }),
      );

      yield* Ref.set(hub.archives, [archivedByAgent(itemId(2))]);
      yield* Ref.set(hub.archivedFolder, { id: itemId(990), name: "Old pumps" });
      yield* change(orchardItems);
      yield* TestHost.settle;

      yield* openMenu(play, "Pump report");
      yield* play.click(menuItem("Restore"));
      yield* TestHost.settle;
      yield* play
        .expect(
          Locator.text(
            'The original folder, "Old pumps", stays archived. Restoring moves this item to the folder you choose.',
          ),
        )
        .toExist();
      yield* play.expect(Locator.text("no longer available")).toBeAbsent();

      yield* play.change(location, itemId(999));
      yield* play.click(button("Restore").pipe(inDialog("Restore to another folder")));
      yield* TestHost.settle;
      yield* play.expect(HtmlLocator.role("dialog")).toBeAbsent();
      assert.equal(hub.moved.length, 1);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "the Library's Trash searches and restores without leaving the Library",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, address, change } = yield* openPage(
        AppRoute.Library({ search: { browse: "trash" } }),
      );

      yield* Ref.set(hub.trashed, [
        { item: itemId(1), version: null },
        { item: itemId(2), version: null },
        { item: itemId(3), version: null },
      ]);
      yield* change(orchardItems);
      yield* TestHost.settle;

      yield* play.type(shelfSearch("Trash"), "pump");
      yield* TestClock.adjust("300 millis");
      yield* TestHost.settle;
      yield* play.expect(link("Pump report")).toExist();
      yield* play.expect(link("Connector lid")).toBeAbsent();
      yield* play.type(shelfSearch("Trash"), "");
      yield* TestClock.adjust("300 millis");
      yield* TestHost.settle;
      yield* play.expect(link("Connector lid")).toExist();

      yield* openMenu(play, "Pump report");
      yield* play.click(menuItem("Restore"));
      yield* TestHost.settle;
      assert.deepEqual(hub.edits, ["Restore"]);
      yield* play.expect(link("Pump report")).toBeAbsent();

      yield* play.expect(link("Connector lid")).toExist();
      assert.equal(address(), "/library?browse=trash");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "sorting Archive or Trash keeps the order of Folders, and leaving one clears its search",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, preferences, follow, change } = yield* openPage(foldersPage);
      yield* Ref.set(hub.archives, [archivedByAgent(itemId(1)), archivedByAgent(itemId(2))]);
      yield* change(orchardItems);
      yield* TestHost.settle;
      const before = (yield* SubscriptionRef.get(preferences.state)).library.sort;

      yield* follow(link("Archive"));
      yield* play.expect(button("Archived, sorted descending")).toExist();
      yield* play.click(button("Sort by Name"));
      yield* TestHost.settle;
      yield* play.expect(button("Name, sorted ascending")).toExist();
      assert.match(hub.listed.at(-1), { archived: true, sort: { by: "title", descending: false } });
      assert.deepEqual((yield* SubscriptionRef.get(preferences.state)).library.sort, before);

      yield* play.type(shelfSearch("Archive"), "pump");
      yield* TestClock.adjust("300 millis");
      yield* TestHost.settle;
      yield* play.expect(link("Connector lid")).toBeAbsent();
      yield* follow(link("Back to folders"));
      yield* play.expect(button("Projects")).toExist();
      yield* play.expect(link("Pump report")).toBeAbsent();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a compact row's description names its kind of file on a phone",
  testEffect(() =>
    Effect.gen(function* () {
      yield* TestMediaQueries.set(phoneWidth, true);
      const { play } = yield* openPage(AppRoute.Library());
      const about = play.root.get(link("Pump report")).attrs?.["aria-describedby"];
      const description = play.root.get(Locator.attr("id", String(about)));
      assert.match(Locator.textOf(description), /Document/u);
    }).pipe(Effect.provide(Layer.merge(TestHost.layer(), TestMediaQueries.layer))),
  ),
);

test(
  "Trash runs one action at a time, so each restored item is reported by its own name",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, change } = yield* openPage(
        AppRoute.Library({ search: { browse: "trash" } }),
      );

      yield* Ref.set(hub.trashed, [
        { item: itemId(1), version: null },
        { item: itemId(2), version: null },
      ]);
      yield* change(orchardItems);
      yield* hub.organizing.close;
      yield* openMenu(play, "Pump report");
      yield* play.click(menuItem("Restore"));
      yield* openMenu(play, "Connector lid");
      yield* play.expect(menuItem("Restore")).toHaveAttribute("aria-disabled", "true");
      yield* play.expect(menuItem("Delete permanently")).toHaveAttribute("aria-disabled", "true");
      yield* hub.organizing.open;
      yield* TestHost.settle;
      yield* play.expect(link("Pump report")).toBeAbsent();
      yield* play.expect(link("Connector lid")).toExist();
      assert.deepEqual(hub.edits, ["Restore"]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "Trash stays in Folders when its count can't load, and says when its list may be out of date",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, visit, change } = yield* openPage(AppRoute.Library());
      yield* visit("/library?browse=folders");
      yield* play.expect(link("Trash")).toBeAbsent();
      yield* Ref.set(hub.trashInterrupted, true);
      yield* change(orchardItems);
      yield* play.expect(link("Trash")).toExist();
      yield* visit("/library");
      yield* visit("/library?browse=folders");
      yield* play.expect(link("Trash")).toExist();
      yield* play.expect(link("Archive")).toBeAbsent();
      yield* play.expect(Locator.text("0 items")).toBeAbsent();

      yield* Ref.set(hub.trashInterrupted, false);
      yield* Ref.set(hub.trashed, [{ item: itemId(1), version: null }]);
      yield* change(orchardItems);
      yield* visit("/library?browse=trash");
      yield* play.expect(link("Connector lid")).toExist();

      yield* Ref.set(hub.trashInterrupted, true);
      yield* change(orchardItems);
      yield* play.expect(link("Connector lid")).toExist();
      yield* play.expect(Locator.text("Couldn’t refresh the trash.")).toExist();
      assert.equal(play.root.all(button("Try again")).length, 1);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "Archive opened from a search in Projects shows only its own path and order",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, visit, change } = yield* openPage(AppRoute.Library());
      yield* Ref.set(hub.archives, [archivedByAgent(itemId(2))]);
      yield* change(orchardItems);
      yield* visit("/library?browse=projects&archived=true");
      yield* play.expect(heading("Archive")).toExist();
      yield* play.expect(heading("Projects")).toBeAbsent();
      yield* play.expect(button("Archived, sorted descending")).toExist();
      yield* play.expect(link("Pump report")).toExist();
      assert.equal(play.root.all(link("Back to folders")).length, 1);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an icon is chosen inside the Edit dialog, and Reset icon goes back to the default",
  testEffect(() =>
    Effect.gen(function* () {
      yield* Effect.promise(() => import("#/ui/IconPicker.ts"));
      const { play, hub } = yield* openPage(latest(2));
      const changeIcon = button("Change icon");
      const back = button("Back to details");
      const star = HtmlLocator.role("radio", { name: "star" });

      const openPicker = Effect.gen(function* () {
        yield* play.click(button("Edit details"));
        yield* play.click(changeIcon);
        yield* TestHost.settle;
        yield* play.expect(button("Save")).toBeAbsent();
        yield* play.click(star);
      });

      yield* openPicker;
      yield* play.click(back);
      yield* play.submit(editFile);
      yield* TestHost.settle;
      assert.deepEqual(hub.edits, ["SetIcon"]);

      yield* openPicker;
      yield* play.click(button("Reset icon"));
      yield* play.click(back);
      yield* play.expect(changeIcon).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "files in one list can each have their own symbol or logo",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, change, visit } = yield* openPage(AppRoute.Library());

      const model = (index: number) =>
        savedItem(index, { title: `Part ${index}`, kind: "model", files: [savedFile("part.stl")] });

      yield* Ref.set(
        hub.icons,
        new Map([
          [itemId(1), "star"],
          [itemId(2), "rocket"],
          [itemId(3), "logo:docker"],
          [itemId(4), "logo:postgresql"],
        ]),
      );
      yield* change([model(1), model(2), model(3), model(4)]);
      yield* visit("/library");
      assert.equal(play.root.all(link(/^Part/)).length, 4);
      yield* play.expect(Locator.attr("src", "/icons/logos/docker.svg")).toExist();
      yield* play.expect(Locator.attr("src", "/icons/logos/postgresql.svg")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
