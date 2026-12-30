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

import { TrackGroupDrag } from "../groups/groupDrag.ts";
import { phoneWidth } from "../overview/phoneDetails.ts";
import { orchard, studio, studioPicture, workshop } from "../sessions/testSessions.ts";
import { filesFromInput } from "./adding/chosenFiles.ts";
import { droppedFiles } from "./adding/droppedFiles.ts";
import { watchFrame } from "./preview/page/watchFrame.ts";
import {
  addedItem,
  archivedByAgent,
  itemId,
  orchardItems,
  savedFile,
  savedItem,
  type testLibraryHub,
  withVersion,
} from "./testLibrary.ts";
import { openPage } from "./testLibraryPage.ts";

import type { Preferences } from "@fleetfrog/protocol/domain/preferences";

import type { LibrarySearch } from "./libraryView.ts";

const savedPage = (scripts: PageScripts) => () =>
  SavedPage.cases.Page.make({ address: "/library-pages/index.html", scripts });

const link = (name: string | RegExp) => HtmlLocator.role("link", { name });
const button = (name: string | RegExp) => HtmlLocator.role("button", { name });
const searchBox = HtmlLocator.role("searchbox", { name: "Search the Library" });

const latest = (index: number) => AppRoute.LibraryItem({ params: { item: itemId(index) } });

const twoVersions = [
  savedItem(1, {
    title: "Pump report",
    kind: "document",
    files: [savedFile("report.md"), savedFile("charts/flow.png"), savedFile("order.txt")],
    versions: 2,
  }),
] as const;

const report = (text: string) => ({ text, items: twoVersions });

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

      const { play, follow } = yield* openPage(AppRoute.Library({ search: {} }), {
        items: [item, appOnly, missing],
      });

      yield* play.expect(link("Valve notes")).toHaveText(/Executor/u);
      yield* play.expect(link("Valve sizes")).toHaveText(/Workshop PC/u);

      yield* play.expect(link("Valve plan")).toHaveText(/Studio/u);
      assert(!Locator.textOf(play.root.get(link("Valve plan"))).includes("FleetFrog CLI"));
      yield* follow(link("Valve plan"));
      yield* play.expect(Locator.text("FleetFrog CLI on Studio")).toExist();
      assert(!play.root.query(link("Which pump suits the orchard?")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "items show the picture of the machine that made them, in groups and in search results",
  testEffect(() =>
    Effect.gen(function* () {
      const document = { kind: "document", files: [savedFile("report.md")] } as const;
      const removed = itemId(900);

      const { play } = yield* openPage(AppRoute.Library(), {
        items: [
          savedItem(1, { ...document, title: "Pump report" }),
          savedItem(2, { ...document, title: "Pump list", byHand: true }),
          savedItem(3, { ...document, title: "Pump plan", machine: removed }),
        ],
      });

      const picturesShown = Effect.gen(function* () {
        const inside = (title: string, part: ReturnType<typeof link>) =>
          part.pipe(Locator.inside(link(title)));

        yield* play.expect(inside("Pump report", studioPicture)).toExist();
        yield* play.expect(inside("Pump list", Locator.text("Saved manually"))).toExist();
        yield* play.expect(inside("Pump plan", Locator.text("Unknown machine"))).toExist();
        assert.equal(play.root.all(studioPicture).length, 1);
      });

      yield* picturesShown;
      yield* play.type(searchBox, "pump");
      yield* TestClock.adjust("300 millis");
      yield* TestHost.settle;
      yield* picturesShown;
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
      yield* play.click(button("Show more items"));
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

const typedItems = (kind: "document" | "image", from: number, count: number) =>
  Array.from({ length: count }, (_, index) =>
    savedItem(from + index, {
      title: `${kind} ${from + index}`,
      kind,
      files: [savedFile(kind === "image" ? "pump.png" : "report.md")],
      project: orchard,
    }),
  );

const whileLoading = [
  {
    where: "a project's group",
    search: {},
    documents: { documents: 0, images: 0, waiting: 3, more: 0 },
    images: { documents: 0, images: 0, waiting: 12, more: 0 },
    all: { documents: 0, images: 0, waiting: 12, more: 0 },
  },
  {
    where: "one project's list",
    search: { projects: [ProjectId.make(orchard)] },
    documents: { documents: 3, images: 0, waiting: 0, more: 0 },
    images: { documents: 0, images: 0, waiting: 14, more: 0 },
    all: { documents: 0, images: 0, waiting: 17, more: 0 },
  },
];

for (const { where, search, ...expected } of whileLoading) {
  test(
    `choosing a type in ${where} keeps room for its items until they arrive`,
    testEffect(() =>
      Effect.gen(function* () {
        const { play, hub, visit } = yield* openPage(AppRoute.Library({ search }), {
          items: [...typedItems("image", 1, 14), ...typedItems("document", 20, 3)],
        });

        const choose = Effect.fnUntraced(function* (chosen: LibrarySearch) {
          yield* hub.answering.close;
          yield* visit(AppRoute.Library.href({ search: chosen }));

          const seen = {
            documents: play.root.all(link(/^document /u)).length,
            images: play.root.all(link(/^image /u)).length,
            waiting: play.root.all(Locator.tag("li")).filter((row) => Locator.textOf(row) === "")
              .length,
            more: play.root.all(button(/^Show/u)).length,
          };

          yield* hub.answering.open;
          yield* TestHost.settle;

          return seen;
        });

        assert.deepEqual(yield* choose({ ...search, type: "documents" }), expected.documents);
        assert.deepEqual(yield* choose({ ...search, type: "images" }), expected.images);
        assert.deepEqual(yield* choose(search), expected.all);
      }).pipe(Effect.provide(TestHost.layer())),
    ),
  );
}

test(
  "a document with several files says how many it has, and a website doesn't",
  testEffect(() =>
    Effect.gen(function* () {
      const { items } = report("");

      const site = savedItem(2, {
        title: "Pump site",
        kind: "website",
        files: [savedFile("index.html"), savedFile("site.css")],
      });

      const { play, follow } = yield* openPage(AppRoute.Library(), { items: [...items, site] });

      assert(play.root.all(Locator.text("Document · 3 files", { exact: true })).length > 0);
      assert(play.root.all(Locator.text("Website", { exact: true })).length > 0);
      yield* follow(link("Pump report"));
      assert(play.root.all(Locator.text("Document · 3 files · Version 2")).length > 0);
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
  "a compact list ticks an item whose latest version has a confirmed result",
  testEffect(() =>
    Effect.gen(function* () {
      const about = (index: number, title: string, version: number, confirmed: boolean) =>
        savedItem(index, {
          title,
          kind: "document",
          files: [savedFile("report.md")],
          versions: 2,
          result: { record: `result-${index}`, title: `${title} works`, version, confirmed },
        });

      const { play, preferences } = yield* openPage(AppRoute.Library(), {
        items: [about(1, "Pump", 2, true), about(2, "Seed", 2, false), about(3, "Valve", 1, true)],
      });

      yield* SubscriptionRef.update(preferences.state, (current) => ({
        ...current,
        library: { ...current.library, compact: true },
      }));

      yield* TestHost.settle;
      assert.contains(Locator.textOf(play.root.get(link("Pump"))), "Confirmed result: Pump works");
      assert(!/result/i.test(Locator.textOf(play.root.get(link("Valve")))));
      assert(!/result/i.test(Locator.textOf(play.root.get(link("Seed")))));

      yield* TestMediaQueries.set(phoneWidth, true);
      yield* TestHost.settle;
      assert.contains(Locator.textOf(play.root.get(link("Pump"))), "Confirmed result: Pump works");
      assert.contains(
        Locator.textOf(play.root.get(link("Seed"))),
        "Result, not confirmed: Seed works",
      );
      assert(!/result/i.test(Locator.textOf(play.root.get(link("Valve")))));
    }).pipe(Effect.provide(Layer.merge(TestHost.layer(), TestMediaQueries.layer))),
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
      yield* follow(link(/Version 3/));
      const exact = AppRoute.LibraryVersion.href({ params: { item: itemId(1), version: 3 } });
      assert.equal(address(), exact);
      yield* play.expect(Locator.text("Version 3")).toExist();
      yield* follow(link(/Version 7/));
      assert.equal(address(), `/library/${itemId(1)}`);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "nothing from the last item can be opened or downloaded while the next one loads",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, follow } = yield* openPage(latest(1));
      const target = (name: string) => play.root.get(link(name)).attrs?.href;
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
  "the list leaves out a result about an older version",
  testEffect(() =>
    Effect.gen(function* () {
      const about = (index: number, title: string, version: number) =>
        savedItem(index, {
          title,
          kind: "document",
          files: [savedFile("report.md")],
          versions: 2,
          result: { record: `result-${index}`, title: `${title} works`, version, confirmed: true },
        });

      const { play } = yield* openPage(AppRoute.Library(), {
        items: [about(1, "Pump", 2), about(2, "Valve", 1)],
      });

      const showsLatestOnly = () => {
        assert.contains(
          Locator.textOf(play.root.get(link("Pump"))),
          "Confirmed result: Pump works",
        );
        assert(!/result/i.test(Locator.textOf(play.root.get(link("Valve")))));
      };

      showsLatestOnly();
      yield* play.click(button("Big grid"));
      yield* TestHost.settle;
      yield* play.expect(HtmlLocator.role("button", { name: /^Sort by/u })).toBeAbsent();
      showsLatestOnly();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a new item appears in a list you have opened further",
  testEffect(() =>
    Effect.gen(function* () {
      const sameProject = orchardItems.map((item) => ({ ...item, project: orchard }));

      const { play, hub } = yield* openPage(AppRoute.Library(), {
        items: sameProject.slice(1),
        pageSize: 2,
      });

      yield* play.click(button("Show 1 more"));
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
  "the count matches the list when you return to a search",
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
      const announced = play.root.all(HtmlLocator.role("status")).map(Locator.textOf);
      assert(announced.includes(`${listed} item${listed === 1 ? "" : "s"}`));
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
  "an item opened at one version stays there and offers to follow the latest",
  testEffect(() =>
    Effect.gen(function* () {
      const { items, text, newer } = twoReports();
      const exact = AppRoute.LibraryVersion({ params: { item: itemId(1), version: 2 } });
      const { play, change, follow, address } = yield* openPage(exact, { items, text });
      yield* play.expect(link("Follow the latest")).toHaveCount(0);

      yield* change([newer]);
      yield* play.expect(Locator.text("The spare pump works.")).toExist();
      yield* play.expect(marked).toHaveCount(0);

      yield* follow(link("Follow the latest"));
      yield* play.expect(Locator.text("The spare pump is broken.")).toExist();
      assert.equal(address(), `/library/${itemId(1)}`);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "versions saved close together share a line that opens to show each one",
  testEffect(() =>
    Effect.gen(function* () {
      const { newer } = twoReports();

      const { play, visit } = yield* openPage(latest(1), {
        items: [withVersion(withVersion(newer, newer.files), newer.files)],
      });

      const versions = HtmlLocator.role("region", { name: /^Versions/u });
      const rows = HtmlLocator.role("link", { name: /^Version/u }).pipe(Locator.inside(versions));

      assert.equal(play.root.all(rows).length, 2);
      yield* play.click(button("+3 versions saved around the same time"));
      assert.equal(play.root.all(rows).length, 5);

      yield* visit(AppRoute.LibraryVersion.href({ params: { item: itemId(1), version: 4 } }));
      assert.equal(play.root.all(rows).length, 5);
      yield* play.expect(button(/saved around the same time/u)).toHaveCount(0);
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

      const tile = Locator.text("2 files · v2", { exact: true });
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
          yield* play.click(Locator.text("None"));
        }

        yield* play.click(button("Apply"));
        yield* TestHost.settle;
        assert.deepEqual(yield* Queue.take(preferences.saves), {
          library: { sections: reset ? "folder" : "none" },
        });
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
      yield* play.expect(Locator.text("2 files · v2", { exact: true })).toExist();
      assert.equal((yield* SubscriptionRef.get(preferences.state)).library.layout, "list");
      yield* play.click(button("Back to options"));
      yield* play.click(button("Cancel"));
      yield* play.expect(Locator.text("2 files · v2", { exact: true })).toBeAbsent();
      yield* play.click(button("View options"));
      yield* play.click(Locator.text("Small grid"));
      yield* play.click(button("Apply"));
      yield* TestHost.settle;
      assert.equal((yield* SubscriptionRef.get(preferences.state)).library.smallTiles, true);
      assert.equal((yield* SubscriptionRef.get(preferences.state)).library.layout, "grid");
      yield* play.expect(Locator.text("2 files · v2", { exact: true })).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "moving a column in one project's list keeps the place of the Project column it leaves out",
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
        "project",
        "version",
        "machine",
        "size",
        "saved",
      ]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

const inDialog = (name: string) => Locator.inside(HtmlLocator.role("dialog", { name }));
const adding = inDialog("Save item");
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
      yield* play.click(button("Save item"));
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
      yield* play.click(button("Save item"));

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
      yield* play.click(button("Save item"));
      yield* play.change(Locator.attr("aria-label", "Choose a folder"), {
        files: [
          chosenFile("site/index.html", 20),
          chosenFile("site/css/pond.css", 20),
          chosenFile("site/.git/config", 20),
        ],
      });
      yield* play.expect(Locator.text("Hidden files and folders were left out.")).toExist();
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
      yield* play.click(button("Save item"));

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

      yield* play.click(button("Save item"));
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

      yield* play.click(button("Save item"));
      yield* play.expect(Locator.text("Loading projects…").pipe(adding)).toExist();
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

const document = (index: number, title: string, changes = {}) =>
  savedItem(index, { title, kind: "document", files: [savedFile("a.md")], ...changes });

const savedCopy = (hub: Effect.Success<ReturnType<typeof testLibraryHub>>, title: string) =>
  Ref.get(hub.items).pipe(
    Effect.flatMap((items) => Effect.fromNullishOr(items.find((item) => item.title === title))),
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

const moveForm = Locator.tag("form").pipe(inDialog("Move item"));
const field = (name: string) => Locator.attr("name", name);

test(
  "an item moves to a new folder in its project, and the project's list can be filtered to it",
  testEffect(() =>
    Effect.gen(function* () {
      const project = ProjectId.make(orchard);
      const { play, visit, hub } = yield* openPage(latest(2));

      yield* play.expect(link("Reports")).toBeAbsent();
      yield* play.click(button("Move"));
      yield* TestHost.settle;
      yield* play.change(field("folder"), "new");
      yield* play.type(field("new-folder"), "Reports");
      yield* staysOpenWhileSaving({ play, hub }, "Move item", play.submit(moveForm));
      yield* play.expect(moveForm).toBeAbsent();
      yield* play.expect(link("Reports")).toExist();
      assert.equal((yield* savedCopy(hub, "Pump report")).folder, "Reports");

      yield* visit(AppRoute.Library.href());
      yield* play.click(button("Filters"));
      yield* play.expect(button("Project")).toExist();
      yield* play.expect(button("Folder")).toBeAbsent();
      yield* visit(AppRoute.Library.href({ search: { projects: [project] } }));
      yield* play.expect(link("Connector lid")).toExist();
      yield* play.click(button("Folder"));
      yield* play.click(button(/^Reports/u));
      yield* TestHost.settle;
      yield* play.expect(link("Connector lid")).toBeAbsent();
      yield* play.expect(link("Pump report")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an item can be pinned and unpinned",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub } = yield* openPage(latest(2));
      yield* hub.answering.close;
      yield* play.click(button("Pin"));
      yield* play.expect(button("Move")).toHaveAttribute("aria-disabled", "true");
      yield* hub.answering.open;
      yield* TestHost.settle;
      assert.equal((yield* savedCopy(hub, "Pump report")).pinned, true);
      yield* play.click(button("Unpin"));
      yield* TestHost.settle;
      yield* play.expect(button("Pin")).toExist();
      assert.equal((yield* savedCopy(hub, "Pump report")).pinned, false);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "saving an item offers folders only for a project that has them",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub } = yield* openPage(AppRoute.Library(), {
        items: [
          savedItem(1, {
            title: "Bed plan",
            kind: "document",
            files: [savedFile("plan.md")],
            folder: "Drawings",
          }),
        ],
      });

      yield* play.click(button("Save item"));
      yield* play.change(fileInput, { files: [chosenFile("notes.md", 20)] });
      yield* play.expect(field("folder").pipe(adding)).toBeAbsent();
      yield* play.change(field("project").pipe(adding), orchard);
      yield* play.change(field("folder").pipe(adding), "folder:Drawings");
      yield* play.submit(addForm);
      yield* TestHost.settle;
      assert.deepEqual(
        hub.saves.map(({ to }) => to),
        [{ _tag: "New", title: "notes", project: orchard, folder: "Drawings" }],
      );
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

const versionForm = Locator.tag("form").pipe(inDialog("Add version"));

test(
  "a version added by hand joins its item, whichever version was open",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, address } = yield* openPage(
        AppRoute.LibraryVersion({ params: { item: itemId(1), version: 3 } }),
      );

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
      yield* play.click(button("Add version"));
      assert(play.root.query(wholeFolder));
      yield* visit(AppRoute.print(latest(1)));
      yield* play.click(button("Add version"));
      assert(play.root.query(versionForm));
      assert(!play.root.query(wholeFolder));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

const startInterruptedUpload = Effect.gen(function* () {
  const page = yield* openPage(AppRoute.Library());
  yield* page.play.click(button("Save item"));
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
      yield* play.expect(HtmlLocator.role("dialog", { name: "Save item" })).toHaveCount(0);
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
      yield* play.click(button("Save item"));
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
  "deleting an item that a result points to asks first and names the result",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub } = yield* openPage(latest(1));
      yield* play.click(button("Move item to the trash"));
      yield* TestHost.settle;
      const confirming = inDialog("Move item to the trash?");
      yield* play.expect(Locator.text("Fits the connector").pipe(confirming)).toExist();
      assert.deepEqual(yield* Ref.get(hub.trashed), []);

      yield* staysOpenWhileSaving(
        { play, hub },
        "Move item to the trash?",
        play.click(button("Move item to the trash").pipe(confirming)),
      );
      yield* play.expect(button("Restore")).toExist();
      assert.deepEqual(yield* Ref.get(hub.trashed), [{ item: itemId(1), version: null }]);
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

      yield* play.click(button("Move version 3 to the trash"));
      yield* TestHost.settle;
      yield* play.expect(button("Undo")).toExist();
      yield* play.expect(Locator.text("The lid changed.")).toExist();
      yield* play.expect(button("Add version")).toHaveCount(0);
      assert.deepEqual(yield* Ref.get(hub.trashed), [{ item: itemId(1), version: 3 }]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a deleted version opens from its own address, says it's in the trash and can be restored there",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, visit } = yield* openPage(latest(2));
      yield* Ref.set(hub.trashed, [{ item: itemId(1), version: 3 }]);
      yield* visit(AppRoute.LibraryVersion.href({ params: { item: itemId(1), version: 3 } }));
      yield* play.expect(Locator.text("· Version 3")).toExist();
      yield* play.expect(link("Follow the latest")).toExist();
      yield* play.expect(Locator.text("Version 3 is in the ")).toExist();
      yield* play.expect(button(/^Delete/u)).toHaveCount(0);

      yield* play.click(button("Restore"));
      yield* TestHost.settle;
      assert.deepEqual(yield* Ref.get(hub.trashed), []);
      yield* play.expect(button("Move version 3 to the trash")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

const replacementBox = HtmlLocator.role("combobox", { name: "Replaced by (optional)" });

test(
  "archiving an item with a replacement says so on the item and leaves the list until it's restored",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, visit } = yield* openPage(latest(2));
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
      yield* play.expect(Locator.text('No items match "pump".')).toExist();
      yield* play.click(button("Show 1 archived item"));
      yield* TestHost.settle;
      assert.equal(address(), "/library?archived=true");
      yield* play.expect(link("Pump report")).toExist();
      yield* play.expect(Locator.text("Replaced by Connector lid")).toExist();

      yield* visit(
        AppRoute.Project.href({
          params: { projectId: ProjectId.make(orchard) },
          search: { tab: "library", archived: true },
        }),
      );
      yield* play.expect(link("Connector lid")).toExist();
      yield* play.expect(link("Planting checklist")).toHaveCount(0);
      yield* play.click(button("Remove filter: Archived"));
      yield* TestHost.settle;
      yield* play.expect(link("Connector lid")).toHaveCount(0);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an item shows the decisions about it, and the list only those about its latest version",
  testEffect(() =>
    Effect.gen(function* () {
      const decision = (index: number, title: string, version: number) => ({
        record: itemId(index),
        title,
        version,
        project: orchard,
        explanation: null,
      });

      const { play, follow } = yield* openPage(AppRoute.Library(), {
        items: [
          savedItem(1, {
            title: "Pump report",
            kind: "document",
            files: [savedFile("report.md")],
            versions: 2,
            decisions: [
              decision(801, "Buy the diaphragm pump", 2),
              decision(802, "Skip the solar kit", 1),
            ],
          }),
        ],
      });

      yield* play.expect(Locator.text("Buy the diaphragm pump")).toExist();
      yield* play.expect(Locator.text("Skip the solar kit")).toHaveCount(0);
      yield* follow(link("Pump report"));
      yield* play.expect(link("Buy the diaphragm pump")).toExist();
      yield* play.expect(link("Skip the solar kit")).toExist();
      assert.equal(play.root.all(Locator.text("About version 1")).length, 1);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "projects open and close as groups, remembered for next time, and old ones fold into one line",
  testEffect(() =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.UTC(2026, 8, 1, 7));

      const quiet = Array.from({ length: 7 }, (_, index) =>
        savedItem(400 + index, {
          title: `Old plan ${index}`,
          kind: "document",
          files: [savedFile("a.md")],
          project: itemId(700 + index),
        }),
      );

      const { play, preferences } = yield* openPage(AppRoute.Library(), {
        items: [...orchardItems, ...quiet],
        opened: [],
      });

      const group = (name: RegExp) => HtmlLocator.role("button", { name });
      yield* play.expect(link("Pump report")).toBeAbsent();
      yield* play.click(group(/^Orchard/u));
      yield* TestHost.settle;
      yield* play.expect(link("Pump report")).toExist();
      yield* play.expect(link("Site photos")).toBeAbsent();
      assert.deepEqual((yield* SubscriptionRef.get(preferences.state)).openLibraryProjects, [
        orchard,
      ]);

      assert.equal(play.root.all(group(/^Unknown project/u)).length, 2);
      yield* play.click(button("5 older projects"));
      assert.equal(play.root.all(group(/^Unknown project/u)).length, 7);

      yield* play.click(group(/^Orchard/u));
      yield* TestHost.settle;
      yield* play.expect(link("Pump report")).toBeAbsent();

      const { play: reopened } = yield* openPage(AppRoute.Library(), {
        items: [...orchardItems, ...quiet],
        opened: [itemId(706)],
      });

      yield* reopened.expect(link("Old plan 6")).toExist();

      const choices = HtmlLocator.role("group", { name: "Project" });

      const filterBy = (name: RegExp) =>
        reopened
          .click(button(name).pipe(Locator.inside(choices)))
          .pipe(Effect.andThen(TestHost.settle));

      yield* reopened.click(button("Filters"));
      yield* reopened.click(button("Project"));
      yield* filterBy(/^Orchard/u);
      yield* filterBy(/^Workshop/u);
      yield* reopened.click(button("Done"));
      yield* reopened.click(HtmlLocator.role("button", { name: /^Orchard/u, expanded: false }));
      yield* TestHost.settle;
      yield* reopened.expect(link("Old plan 6")).toBeAbsent();
      yield* reopened.click(
        button("Clear all").pipe(
          Locator.inside(HtmlLocator.role("group", { name: "Active filters" })),
        ),
      );
      yield* TestHost.settle;
      yield* reopened.expect(link("Old plan 6")).toExist();

      const older = () => reopened.root.all(group(/^Unknown project/u));
      yield* reopened.click(
        HtmlLocator.role("button", { name: /^Unknown project/u, expanded: true }),
      );
      yield* TestHost.settle;
      yield* reopened.expect(link("Old plan 6")).toBeAbsent();
      assert.equal(older().length, 7);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

for (const project of [false, true]) {
  test(
    `renaming from an item keeps its neighbours and the folder filter on return to ${project ? "the project" : "the Library"}`,
    testEffect(() =>
      Effect.gen(function* () {
        const projectId = ProjectId.make(orchard);
        const folders = ["Reports"];

        const { play, follow, address } = yield* openPage(
          project
            ? AppRoute.Project({ params: { projectId }, search: { tab: "library", folders } })
            : AppRoute.Library({ search: { projects: [projectId], folders } }),
          {
            items: [
              document(1, "Pump report", { folder: "Reports" }),
              document(2, "Valve report", { folder: "Reports" }),
              document(3, "Loose notes"),
            ],
          },
        );

        yield* follow(link("Pump report"));
        yield* play.click(button("Rename folder"));
        yield* play.type(field("folder-name"), "Site reports");
        yield* play.submit(
          Locator.tag("form").pipe(
            Locator.inside(HtmlLocator.role("dialog", { name: /^Rename folder/u })),
          ),
        );
        yield* TestHost.settle;
        yield* play.expect(Locator.text("of 2")).toExist();
        yield* follow(link(project ? "Back to project" : "Back to the Library"));
        assert.equal(
          new URL(address() ?? "", "https://example.org").searchParams.get("folders"),
          '["Site reports"]',
        );
        yield* play.expect(link("Valve report")).toExist();
        yield* play.expect(link("Loose notes")).toBeAbsent();
      }).pipe(Effect.provide(TestHost.layer())),
    ),
  );
}

test(
  "renaming from a folder heading moves pinned items too and leaves other projects alone",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub } = yield* openPage(
        AppRoute.Library({ search: { projects: [ProjectId.make(orchard)], folders: ["Reports"] } }),
        {
          items: [
            document(1, "Pump report", { folder: "Reports" }),
            document(2, "Pinned report", { folder: "Reports", pinned: true }),
            document(3, "Other report", { project: workshop, folder: "Reports" }),
          ],
        },
      );

      yield* play.click(button("Rename folder Reports"));
      yield* play.type(field("folder-name"), "Site reports");
      yield* play.submit(
        Locator.tag("form").pipe(
          Locator.inside(HtmlLocator.role("dialog", { name: /^Rename folder/u })),
        ),
      );
      yield* TestHost.settle;
      assert.equal((yield* savedCopy(hub, "Pump report")).folder, "Site reports");
      assert.equal((yield* savedCopy(hub, "Pinned report")).folder, "Site reports");
      assert.equal((yield* savedCopy(hub, "Other report")).folder, "Reports");
      yield* play.expect(button("Rename folder Site reports")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an open project shows its pinned items, then its folders, or dates when it has none",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, follow } = yield* openPage(AppRoute.Library(), {
        items: [
          document(1, "Loose notes"),
          document(2, "Site report", { folder: "Reports" }),
          document(3, "Bed drawing", { folder: "Drawings" }),
          document(4, "Start here", { folder: "Reports", pinned: true }),
          document(5, "Workshop plan", { project: workshop }),
        ],
      });

      const headings = () =>
        play.root
          .all(HtmlLocator.role("heading", { level: 3 }))
          .map((node) => Locator.textOf(node));

      assert.deepEqual(headings(), [
        "Pinned",
        "Drawings",
        "Reports",
        "No folder",
        "Today and yesterday",
      ]);
      yield* follow(link("Bed drawing"));
      yield* play.expect(Locator.text("2 of 4")).toExist();
      yield* follow(link("Next item"));
      yield* play.expect(HtmlLocator.role("heading", { name: "Site report" })).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "the project panel narrows the page to a project and its folders",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, follow, address } = yield* openPage(AppRoute.Library(), {
        items: [
          ...orchardItems,
          savedItem(5, {
            title: "Bed drawing",
            kind: "document",
            files: [savedFile("a.md")],
            folder: "Drawings",
          }),
          savedItem(6, {
            title: "Old fence",
            kind: "document",
            files: [savedFile("fence.md")],
            project: ProjectId.make("0196f1de-0000-7000-8000-00000000dead"),
          }),
        ],
      });

      const entry = (name: RegExp) =>
        HtmlLocator.role("link", { name }).pipe(
          Locator.inside(HtmlLocator.role("navigation", { name: "Library projects" })),
        );

      yield* play.expect(entry(/^Orchard/u)).toBeAbsent();
      yield* play.click(button("View options"));
      yield* play.click(HtmlLocator.role("switch", { name: "Project panel" }));
      yield* play.click(button("Apply"));
      yield* TestHost.settle;
      yield* play.expect(entry(/^Drawings/u)).toBeAbsent();
      yield* follow(entry(/^Orchard/u));
      yield* follow(entry(/^Drawings/u));
      assert.contains(decodeURIComponent(address() ?? ""), 'folders=["Drawings"]');
      yield* play.expect(link("Bed drawing")).toExist();
      yield* play.expect(link("Pump report")).toBeAbsent();
      yield* follow(entry(/^All projects/u));
      assert.equal(address(), "/library");

      yield* play.focus(entry(/^Unknown project/u));
      yield* play.press("ContextMenu");
      yield* play.expectIgnored();
      yield* play.focus(entry(/^Orchard/u));
      yield* play.press("ContextMenu");
      assert.equal(
        play.root.get(HtmlLocator.role("menuitem", { name: "Open in new tab" })).attrs?.href,
        play.root.get(entry(/^Orchard/u)).attrs?.href,
      );
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

const dragItem = Effect.fnUntraced(function* (
  play: Effect.Success<ReturnType<typeof openPage>>["play"],
  title: string,
) {
  const row = play.root
    .all(Locator.attr("data-sortable-item"))
    .find((lifted) => Locator.textOf(lifted).includes(title));

  const held = {
    id: String(row?.attrs?.["data-sortable-item"]),
    from: { list: "results", index: 0 },
  };

  yield* play.mounted(TrackGroupDrag, { _tag: "Started", ...held });

  return Effect.fnUntraced(function* (place: Locator.Locator) {
    const list = String(play.root.get(place).attrs?.["data-sortable-list"]);
    yield* play.mounted(TrackGroupDrag, { _tag: "Dropped", ...held, to: { list, index: 0 } });
    yield* TestHost.settle;
  });
});

test(
  "a dragged item can be dropped on a project that has no items yet",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub } = yield* openPage(AppRoute.Library(), {
        items: orchardItems.filter(({ project }) => project === orchard),
      });

      const emptyWorkshop = HtmlLocator.role("region", { name: "Workshop" });
      const noProject = HtmlLocator.role("region", { name: "No project" });
      const panel = HtmlLocator.role("navigation", { name: "Library projects" });
      const entry = HtmlLocator.role("link", { name: /^Workshop/ }).pipe(Locator.inside(panel));

      yield* play.click(button("View options"));
      yield* play.click(HtmlLocator.role("switch", { name: "Project panel" }));
      yield* play.click(button("Apply"));
      yield* TestHost.settle;
      yield* play.expect(emptyWorkshop).toBeAbsent();
      yield* play.expect(entry).toBeAbsent();

      const drop = yield* dragItem(play, "Pump report");
      yield* play.expect(noProject).toExist();
      yield* play.expect(entry).toExist();
      yield* drop(emptyWorkshop);

      const moved = (yield* Ref.get(hub.items)).find(({ item }) => item === itemId(2));
      assert.equal(moved?.project, workshop);
      yield* play.expect(HtmlLocator.role("region", { name: /^Workshop\s*1$/ })).toExist();
      yield* play.expect(noProject).toBeAbsent();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

for (const { where, narrowed, named } of [
  { where: "search results", narrowed: AppRoute.Library(), named: "Orchard" },
  {
    where: "one project's items",
    narrowed: AppRoute.Library({ search: { projects: [ProjectId.make(orchard)] } }),
    named: "No project",
  },
]) {
  test(
    `an item dragged from ${where} can be dropped on another project`,
    testEffect(() =>
      Effect.gen(function* () {
        const { play, hub } = yield* openPage(narrowed);
        const place = (name: string) => HtmlLocator.role("region", { name });

        if (named === "Orchard") {
          yield* play.type(searchBox, "pump");
          yield* TestClock.adjust("300 millis");
          yield* TestHost.settle;
        }

        yield* play.expect(place("Workshop")).toBeAbsent();
        const drop = yield* dragItem(play, "Pump report");
        yield* play.expect(place(named)).toExist();
        yield* drop(place("Workshop"));
        assert.equal((yield* savedCopy(hub, "Pump report")).project, workshop);
        yield* play.expect(place("Workshop")).toBeAbsent();
      }).pipe(Effect.provide(TestHost.layer())),
    ),
  );
}

test(
  "an item can be dragged out of its folder when everything in the project is in one",
  testEffect(() =>
    Effect.gen(function* () {
      const project = ProjectId.make(orchard);

      const { play, hub } = yield* openPage(AppRoute.Library({ search: { projects: [project] } }), {
        items: [
          document(2, "Site report", { folder: "Reports" }),
          document(3, "Bed drawing", { folder: "Drawings", pinned: true }),
        ],
      });

      const noFolder = Locator.attr(
        "data-sortable-list",
        JSON.stringify({ shownIn: "list", project, folder: null }),
      );

      yield* play.expect(noFolder).toBeAbsent();
      const drop = yield* dragItem(play, "Site report");
      yield* play.expect(Locator.text("No folder").pipe(Locator.inside(noFolder))).toExist();
      yield* drop(noFolder);
      assert.equal((yield* savedCopy(hub, "Site report")).folder, null);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
