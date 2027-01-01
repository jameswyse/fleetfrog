import { Effect } from "effect";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { itemId, savedFile, savedItem, withVersion } from "../testLibrary.ts";
import { openPage } from "../testLibraryPage.ts";

import type { SavedFile } from "./compareFiles.ts";

const link = (name: string | RegExp) => HtmlLocator.role("link", { name });
const button = (name: string | RegExp) => HtmlLocator.role("button", { name });
const picker = (name: string) => HtmlLocator.role("combobox", { name });

const first = savedItem(1, {
  title: "Pump report",
  kind: "document",
  files: [
    savedFile("report.md", 2_400, "1"),
    savedFile("flow.png", 9_000, "1"),
    savedFile("log.txt", 600_000, "1"),
    savedFile("order.txt", 40, "1"),
    savedFile("same.csv", 40, "1"),
  ],
});

const second = withVersion(first, [
  savedFile("report.md", 2_500, "2"),
  savedFile("flow.png", 9_500, "2"),
  savedFile("log.txt", 600_100, "2"),
  savedFile("same.csv", 40, "1"),
  savedFile("valves.md", 40, "2"),
  savedFile("tank.md", 40, "3"),
]);

const third = withVersion(second, second.files);

const compare = (from: number, to: number) =>
  AppRoute.LibraryCompare({ params: { item: itemId(1) }, search: { from, to } });

const formatted = AppRoute.LibraryCompare({
  params: { item: itemId(1) },
  search: { from: 1, to: 2, view: "formatted" },
});

const reports = (address: string) =>
  address.includes("/1/")
    ? "# Pump\n\nFill it with clean water."
    : "# Pump\n\nFill it with cold water.";

const options = { items: [third], text: reports };

test(
  "a version in History compares with the one shown, and Back returns to the item",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, follow, address } = yield* openPage(
        AppRoute.LibraryVersion({ params: { item: itemId(1), version: 2 } }),
        options,
      );

      yield* play.click(button("History"));
      yield* follow(link("Compare version 1 with version 2"));
      assert.equal(address(), `/library/${itemId(1)}/compare?from=1&to=2`);

      yield* play
        .expect(Locator.text("3 files changed · 2 files added · 1 file removed · 1 file unchanged"))
        .toExist();

      yield* follow(link("Back to the item"));
      assert.equal(address(), `/library/${itemId(1)}/versions/2`);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a comparison shows changed words, and names files it can't show lines for",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openPage(compare(1, 2), options);
      const shown = (tag: string) => play.root.all(Locator.tag(tag)).map(Locator.textOf);

      assert.deepEqual(shown("del"), ["Fill it with clean water."]);
      assert.deepEqual(shown("ins"), ["Fill it with cold water."]);
      assert.deepEqual(shown("mark"), ["clean", "cold"]);

      const files = play.root
        .all(Locator.inside(HtmlLocator.role("list", { name: "Changed files" }), Locator.tag("li")))
        .map(Locator.textOf);

      assert.deepEqual(files, [
        "flow.png9 KB to 9.5 KBChanged",
        "log.txt600 KBChanged",
        "valves.md40 bytesAdded",
        "tank.md40 bytesAdded",
        "order.txt40 bytesRemoved",
      ]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a document can be compared as it looks, with its changed words and pictures from both versions",
  testEffect(() =>
    Effect.gen(function* () {
      const pumped = (version: string, words: string) =>
        `# Pump\n\nFill it with **${words}** water.\n\n![The flow ${version}](flow.png)`;

      const { play, follow, address, back } = yield* openPage(compare(1, 2), {
        items: [third],
        text: (from) =>
          from.includes("/1/") ? pumped("before", "clean") : pumped("after today", "cold"),
      });

      yield* follow(link("Formatted"));
      assert.equal(address(), `/library/${itemId(1)}/compare?from=1&to=2&view=formatted`);

      const shown = (tag: string) => play.root.all(Locator.tag(tag)).map(Locator.textOf);
      assert.deepEqual(shown("del").filter(Boolean), ["clean"]);
      assert.deepEqual(shown("ins").filter(Boolean), ["cold"]);
      assert.deepEqual(shown("strong"), ["clean", "cold"]);

      assert.deepEqual(
        play.root.all(Locator.tag("img")).map(({ attrs }) => attrs?.src),
        ["1", "2"].map(
          (version) => `/library-files/c1f9f1a2-51a5-4f0e-8f0c-000000000001/${version}/flow.png`,
        ),
      );

      yield* follow(link("Text"));
      assert.deepEqual(shown("mark"), ["clean", "cold", "before", "after today"]);
      yield* back;
      assert.deepEqual(shown("strong"), ["clean", "cold"]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "formatted comparison keeps literal changes in document properties",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openPage(formatted, {
        items: [third],
        text: (from) => `---\ntitle: A ${from.includes("/1/") ? "&amp;" : "&"} B\n---\n# Pump`,
      });

      yield* play
        .expect(Locator.text("These versions look the same when formatted."))
        .toHaveCount(0);
      assert(play.root.get(Locator.tag("del")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a line break in a property is visible in formatted comparisons",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openPage(formatted, {
        items: [third],
        text: (from) =>
          `---\nnotes: ${from.includes("/1/") ? "|-\n  First\n  Second" : "First Second"}\n---\n# Pump`,
      });

      assert(play.root.get(Locator.tag("table")));
      yield* play
        .expect(Locator.text("These versions look the same when formatted."))
        .toHaveCount(0);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "footnote links reach a note that's shown, whichever version they and the note come from",
  testEffect(() =>
    Effect.gen(function* () {
      const notesLinked = Effect.fnUntraced(function* (before: string, after: string) {
        const { play } = yield* openPage(formatted, {
          items: [third],
          text: (from) => (from.includes("/1/") ? before : after),
        });

        return play.root
          .all(HtmlLocator.role("link", { name: /ootnote/u }))
          .map(({ attrs }) =>
            play.root.all(Locator.attr("id", String(attrs?.href).slice(1))).map(Locator.textOf),
          );
      });

      assert.deepEqual(
        yield* notesLinked(
          "Prime it.[^prime]\n\nRun it.[^run]\n\n[^prime]: Slowly.\n\n[^run]: Ten minutes.",
          "Prime it.\n\nRun it.[^run]\n\n[^run]: Ten minutes.",
        ),
        [["1.Slowly."], ["1.Ten minutes."], ["1"], ["1"]],
      );

      assert.deepEqual(
        yield* notesLinked(
          "Prime the pump slowly.[^1]\n\n[^1]: Ten minutes.",
          "Never run it dry.[^1]\n\n[^1]: Ten minutes.",
        ),
        [["1.Ten minutes."], ["1.Ten minutes."], ["1"]],
      );

      assert.deepEqual(
        yield* notesLinked("Run it.[^1]\n\n[^1]: Ten minutes.", "Run it.[^1]\n\n[^1]: Until noon."),
        [["1.Until noon."], ["1"]],
      );
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a formatted comparison shows markup in a document as text, never as a page",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openPage(formatted, {
        items: [third],
        text: (from) =>
          from.includes("/1/")
            ? "Plain."
            : "<script>alert(1)</script>\n\n[open](javascript:alert(1)) ![](https://x.example/a.png)",
      });

      assert.deepEqual(play.root.all(Locator.tag("script")), []);
      assert.deepEqual(play.root.all(Locator.tag("img")), []);
      assert.equal(play.root.all(Locator.attr("href", "javascript:alert(1)")).length, 0);

      const added = play.root.all(Locator.tag("ins")).map(Locator.textOf).join(" ");
      assert.match(added, /<script>alert\(1\)<\/script>/u);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "choosing another version keeps both in the address, and equal versions say so",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, address } = yield* openPage(compare(1, 3), options);

      yield* play.change(picker("From"), "2");
      yield* TestHost.settle;
      assert.equal(address(), `/library/${itemId(1)}/compare?from=2&to=3`);
      yield* play.expect(Locator.text("These versions have the same files.")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a file that can't be read says so and leaves the rest of the comparison",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openPage(compare(1, 2), { ...options, unreadable: true });

      yield* play
        .expect(Locator.text("Couldn’t compare this file. Check your connection and try again."))
        .toExist();

      yield* play.expect(button("Try again")).toExist();
      assert.equal(play.root.all(link("flow.png")).length, 1);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a version that's gone offers the latest one",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openPage(compare(1, 9), options);
      yield* play.expect(Locator.text("This version is no longer available.")).toExist();
      const latest = play.root.get(link("Open the latest version"));
      assert.equal(latest.attrs?.href, `/library/${itemId(1)}`);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

type SavedFiles = readonly [SavedFile, ...SavedFile[]];

const comparedRows = (before: SavedFiles, after: SavedFiles) =>
  Effect.gen(function* () {
    const earlier = savedItem(1, { title: "Tank notes", kind: "document", files: before });

    const { play } = yield* openPage(compare(1, 2), {
      items: [withVersion(earlier, after)],
      text: reports,
    });

    const headings = play.root.all(Locator.tag("h2")).map(Locator.textOf);

    const rows = play.root
      .all(Locator.inside(HtmlLocator.role("list", { name: "Changed files" }), Locator.tag("li")))
      .map(Locator.textOf);

    return { headings, rows };
  }).pipe(Effect.provide(TestHost.layer()));

test(
  "missing files are unknown, each under its own name",
  testEffect(() =>
    Effect.gen(function* () {
      const kept = savedFile("notes.pdf", 40, "1");
      const lost = { ...savedFile("lost.txt", 40, "1"), missing: true };

      const { rows } = yield* comparedRows(
        [kept, lost],
        [{ ...kept, missing: true }, savedFile("new.txt", 40, "2")],
      );

      assert.deepEqual(rows, [
        "notes.pdfMissing from version 2Unknown",
        "new.txt40 bytesAdded",
        "lost.txtMissing from version 1Unknown",
      ]);
    }),
  ),
);

test(
  "a renamed document shows its changes, and a replaced image isn't called a rename",
  testEffect(() =>
    Effect.gen(function* () {
      const renamed = yield* comparedRows(
        [savedFile("notes.md", 40, "1")],
        [savedFile("guide.md", 40, "2")],
      );

      assert.deepEqual(renamed, { headings: ["guide.md, renamed from notes.md"], rows: [] });

      const replaced = yield* comparedRows(
        [savedFile("tank.png", 40, "1")],
        [savedFile("valve.png", 40, "2")],
      );

      assert.deepEqual(replaced.rows, ["valve.png40 bytesAdded", "tank.png40 bytesRemoved"]);
    }),
  ),
);
