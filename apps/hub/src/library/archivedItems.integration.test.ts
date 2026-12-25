import { randomUUID } from "node:crypto";

import { Effect } from "effect";
import { assert, test } from "ubqtest";

import { LibraryItemMissing } from "@fleetfrog/protocol/library/libraryItem";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { recordedEntries, recordedEvents } from "../activity/testAuditLog.ts";
import { common, header, line } from "../history/testHistory.ts";
import { describe, librarySetup, newest } from "./testLibrary.ts";

import type { Client } from "@fleetfrog/protocol/dashboard/clientApi";
import type { LibraryRead } from "@fleetfrog/protocol/library/libraryItem";

const archiveSetup = Effect.gen(function* () {
  const hub = yield* librarySetup;

  const saveAs = (title: string, project: string | null = null, contents = `${title} grafting`) =>
    hub
      .save({ "notes.md": contents }, { to: { _tag: "New", title, project } })
      .pipe(Effect.map(({ item }) => item));

  const archive = (item: string, replacement?: string, client = hub.editor.client) =>
    client("ArchiveLibraryItem", { item, ...(replacement && { replacement }) });

  const refusal = (...input: Parameters<typeof archive>) =>
    archive(...input).pipe(
      Effect.flip,
      Effect.map((error) => ("because" in error ? error.because : error._tag)),
    );

  const replacementOf = (item: string, client: Client = hub.dashboard) =>
    client("LibraryItem", { item }).pipe(
      Effect.map(({ archived }) => {
        assert(archived);

        return archived.replacement;
      }),
    );

  const list = (filter: Omit<LibraryRead["Items"], "sort"> = {}, client = hub.dashboard) =>
    client("LibraryItems", { sort: newest, ...filter }).pipe(
      Effect.map(({ items, archived }) => ({ items: items.map(({ item }) => item), archived })),
    );

  return { ...hub, saveAs, archive, refusal, replacementOf, list };
});

test(
  "an archived item leaves lists, search, counts and neighbours, and can be read, found and restored",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, dashboard, saveAs, archive, list, download } = yield* archiveSetup;
      const old = yield* saveAs("Orchard plan");
      const current = yield* saveAs("Orchard plan 2");
      const other = yield* saveAs("Lid", null, "No match");
      const search = { text: "grafting" };

      assert.deepEqual(yield* list(search), { items: [current, old], archived: 0 });

      yield* editor.client("ArchiveLibraryItem", {
        item: old,
        reason: "The rows moved.",
        replacement: current,
      });

      const standing = {
        reason: "The rows moved.",
        replacement: { item: current, title: "Orchard plan 2", archived: false },
      };

      assert.deepEqual(yield* list(), { items: [other, current], archived: 1 });
      assert.deepEqual(yield* list(search), { items: [current], archived: 1 });
      assert.deepEqual(yield* list({ text: "No match" }), { items: [other], archived: 0 });
      assert.deepEqual(yield* list({ ...search, archived: true }), {
        items: [old],
        archived: undefined,
      });
      assert.match(yield* dashboard("LibraryItems", { sort: newest, archived: true }), {
        items: [{ item: old, archived: standing }],
      });
      assert.match(yield* dashboard("LibraryCounts", {}), [{ items: 2 }]);
      assert.match(yield* dashboard("LibraryCounts", { archived: true }), [{ items: 1 }]);
      assert.match(yield* dashboard("LibraryNeighbours", { sort: newest, item: current }), {
        position: 2,
        total: 2,
      });
      assert.match(
        yield* dashboard("LibraryNeighbours", { sort: newest, archived: true, item: old }),
        { position: 1, total: 1 },
      );
      assert.match(yield* dashboard("LibraryItem", { item: old }), {
        archived: { ...standing, by: { label: "Test client" }, source: null },
      });
      assert.equal((yield* download({ item: old, version: 1 }, "notes.md")).status, 200);

      yield* editor.client("UnarchiveLibraryItem", { item: old });
      assert.deepEqual(yield* list(search), { items: [current, old], archived: 0 });
      assert.equal((yield* dashboard("LibraryItem", { item: old })).archived, undefined);
      yield* archive(old, undefined, dashboard);
      assert.match(yield* dashboard("LibraryItem", { item: old }), {
        archived: { reason: null, replacement: null, by: null },
      });
    }),
  ),
);

test(
  "the replacement shown is the last one in the chain that's still there to open",
  liveEffect(() =>
    Effect.gen(function* () {
      const { dashboard, saveAs, archive, replacementOf } = yield* archiveSetup;
      const first = yield* saveAs("Plan one");
      const second = yield* saveAs("Plan two");
      const third = yield* saveAs("Plan three");
      const whole = { item: third, version: null };

      yield* archive(first, second);
      yield* archive(second, third);
      assert.match(yield* replacementOf(first), { item: third, archived: false });

      yield* archive(third);
      assert.match(yield* replacementOf(first), { item: third, archived: true });

      yield* dashboard("TrashFromLibrary", whole);
      assert.match(yield* replacementOf(first), { item: second, archived: true });
      assert.equal(yield* replacementOf(second), null);

      yield* dashboard("RestoreToLibrary", whole);
      assert.match(yield* replacementOf(second), { item: third, archived: true });

      yield* dashboard("TrashFromLibrary", whole);
      yield* dashboard("EraseFromLibrary", whole);
      assert.equal(yield* replacementOf(second), null);
    }),
  ),
);

test(
  "erasing items from the middle of a chain keeps the older item pointing to the current one",
  liveEffect(() =>
    Effect.gen(function* () {
      const { dashboard, saveAs, archive, replacementOf, libraryUpkeep, sql } = yield* archiveSetup;

      const plans = yield* Effect.forEach(["One", "Two", "Three", "Four", "Five"], (title) =>
        saveAs(title),
      );

      const [first = "", second = "", third = "", fourth = "", current = ""] = plans;
      yield* archive(first, second);
      yield* archive(second, third);
      yield* archive(third, fourth);
      yield* archive(fourth, current);

      const erased = { item: second, version: null };
      yield* dashboard("TrashFromLibrary", erased);
      yield* dashboard("EraseFromLibrary", erased);
      assert.match(yield* replacementOf(first), { item: current });

      yield* dashboard("TrashFromLibrary", { item: third, version: null });
      yield* dashboard("TrashFromLibrary", { item: fourth, version: null });
      yield* sql`update library_items set trashed_at=now()-interval '31 days'
        where trashed_at is not null`;
      yield* libraryUpkeep.sweep;
      assert.equal((yield* sql`select 1 from library_items`).length, 2);
      assert.match(yield* replacementOf(first), { item: current, archived: false });
    }),
  ),
);

test(
  "archiving refuses a replacement that's gone or archived, and items that aren't there",
  liveEffect(() =>
    Effect.gen(function* () {
      const { dashboard, saveAs, refusal, archive, start } = yield* archiveSetup;
      const old = yield* saveAs("Old");
      const current = yield* saveAs("Current");
      const trashed = yield* saveAs("Trashed");
      yield* dashboard("TrashFromLibrary", { item: trashed, version: null });

      const unfinished = yield* start(dashboard, {
        save: randomUUID(),
        to: { _tag: "New", title: "Unfinished", project: null },
        files: describe({ "notes.md": "Later" }),
      });

      for (const missing of [trashed, unfinished.item, randomUUID()]) {
        assert.equal(yield* refusal(old, missing), "Missing");
        assert.equal(yield* refusal(missing), "LibraryItemMissing");
      }

      yield* archive(old, current);
      assert.equal(yield* refusal(current, old), "Archived");
      assert.equal(yield* refusal(old), "LibraryItemArchived");
    }),
  ),
);

test(
  "two items archived in favour of each other at once can't both be replaced",
  liveEffect(() =>
    Effect.gen(function* () {
      const { saveAs, archive, refusal, list } = yield* archiveSetup;

      for (const round of [1, 2, 3, 4, 5]) {
        const one = yield* saveAs(`One ${round}`);
        const two = yield* saveAs(`Two ${round}`);

        const outcomes = yield* Effect.all(
          [Effect.result(archive(one, two)), Effect.result(archive(two, one))],
          { concurrency: 2 },
        );

        assert.deepEqual(outcomes.map(({ _tag }) => _tag).toSorted(), ["Failure", "Success"]);
        const loser = outcomes[0]._tag === "Failure" ? one : two;
        assert.equal(yield* refusal(loser, loser === one ? two : one), "Archived");
        assert.match(yield* list({ text: `${round}` }), { items: [loser], archived: 1 });
      }
    }),
  ),
);

test(
  "repeating an archive or a restore changes nothing, and each change is recorded once",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, dashboard, saveAs, archive, refusal, sql } = yield* archiveSetup;
      const old = yield* saveAs("Old plan");
      const current = yield* saveAs("New plan");
      const receipt = yield* archive(old, current);
      assert.deepEqual(yield* archive(old, current), receipt);
      assert.equal(yield* refusal(old, current, dashboard), "LibraryItemArchived");
      yield* dashboard("UnarchiveLibraryItem", { item: old });
      yield* editor.client("UnarchiveLibraryItem", { item: old });
      assert.notEqual((yield* archive(old, current)).archive, receipt.archive);

      const entries = yield* recordedEntries(sql, ["Library"]);
      assert.match(entries.slice(2), [
        {
          event: { _tag: "LibraryArchived" },
          by: { viaClient: true },
          detail: { name: "Old plan" },
        },
        { event: { _tag: "LibraryUnarchived" }, detail: { name: "Old plan" } },
        { event: { _tag: "LibraryArchived" } },
      ]);
      assert.equal(entries.length, 5);
    }),
  ),
);

test(
  "an archived item takes no new versions, even one that was already on its way",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, dashboard, saveAs, archive, start, put, sql } = yield* archiveSetup;
      const item = yield* saveAs("Plan");

      const version = () => ({
        save: randomUUID(),
        to: { _tag: "Version" as const, item, expectedVersion: 1 },
        files: describe({ "notes.md": "Second" }),
      });

      const { address } = yield* start(editor.client, version());
      yield* archive(item);

      assert.deepEqual(
        yield* Effect.flip(editor.client("StartLibrarySave", version())),
        new LibraryItemMissing({ archived: true }),
      );
      assert.match(yield* put(address, "notes.md", "Second"), { _tag: "LibraryUploadClosed" });
      assert.match(yield* dashboard("LibraryItem", { item }), { versions: [{ version: 1 }] });

      yield* editor.client("UnarchiveLibraryItem", { item });
      const again = yield* start(editor.client, version());
      assert.match(yield* put(again.address, "notes.md", "Second"), { _tag: "Saved", version: 2 });
      assert.deepEqual((yield* recordedEvents(sql, ["Library"])).slice(-2), [
        "LibraryUnarchived",
        "LibraryVersionSaved",
      ]);
    }),
  ),
);

test(
  "a client that can only read can't archive or restore, and a limited one sees only what it can open",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, reader, dashboard, grant, owner, create, project, ...hub } =
        yield* archiveSetup;

      const { saveAs, archive, refusal, replacementOf, list } = hub;
      const other = randomUUID();
      yield* create(other, editor.client, "remote:example.test/other");
      const mine = yield* saveAs("Mine", project);
      const hidden = yield* saveAs("Hidden", other);
      const limited = yield* grant(owner, "read", [project]);

      assert.equal(yield* refusal(mine, undefined, reader.client), "Denied");
      yield* archive(mine, hidden);
      yield* archive(hidden);

      assert.equal(yield* replacementOf(mine, limited.client), null);
      assert.match(yield* replacementOf(mine, reader.client), { item: hidden });
      assert.deepEqual(yield* list({}, limited.client), { items: [], archived: 1 });
      assert.deepEqual(yield* list({ archived: true }, limited.client), {
        items: [mine],
        archived: undefined,
      });
      assert.equal(
        (yield* Effect.flip(reader.client("UnarchiveLibraryItem", { item: mine })))._tag,
        "Denied",
      );
      assert.match(yield* dashboard("LibraryItems", { sort: newest }), { items: [], archived: 2 });
    }),
  ),
);

test(
  "an archived item links to the session that archived it, for people who can read it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, dashboard, saveAs, archive, history, machineId, key, position } =
        yield* archiveSetup;

      const item = yield* saveAs("Plan");
      const receipt = yield* archive(item);

      yield* history.append(machineId, {
        ...key,
        position,
        target: 2,
        pieces: [
          header,
          line({ ...common, kind: "result", call: "one", body: JSON.stringify(receipt, null, 2) }),
        ],
      });

      assert.match(yield* dashboard("LibraryItem", { item }), {
        archived: { source: { session: key.session, machine: machineId } },
      });
      assert.match(yield* editor.client("LibraryItem", { item }), { archived: { source: null } });
    }),
  ),
);

test(
  "an item shows the current decisions about it, apart from results and the confirmed filter",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, dashboard, grant, owner, create, project, save, saveAs } =
        yield* archiveSetup;

      const { client } = editor;
      const item = yield* saveAs("Lid", project);
      yield* save({ "notes.md": "2" }, { to: { _tag: "Version", item, expectedVersion: 1 } });
      const other = randomUUID();
      yield* create(other, client, "remote:example.test/other");

      const decide = (
        title: string,
        version: number,
        { replaces, projectId = project }: { replaces?: string; projectId?: string } = {},
      ) =>
        client("Record", {
          projectId,
          commandId: randomUUID(),
          kind: "decision",
          title,
          explanation: "Checked with the supplier.",
          library: { item, version },
          ...(replaces !== undefined && { replaces }),
        });

      const first = yield* decide("Use brass", 1);
      yield* decide("Use steel", 1, { replaces: first.recordId });
      yield* decide("Paint it green", 2);
      yield* decide("Order ten", 2, { projectId: other });

      const visible = [
        { title: "Paint it green", version: 2 },
        { title: "Use steel", version: 1 },
      ];

      const seen = yield* dashboard("LibraryItem", { item });
      assert.match(seen.decisions, [
        { title: "Order ten", version: 2, project: other },
        ...visible.map((decision) => ({ ...decision, explanation: "Checked with the supplier." })),
      ]);
      assert.equal(seen.decisions.length, 3);
      assert.match(seen.versions, [{ results: [] }, { results: [] }]);

      const limited = yield* grant(owner, "read", [project]);
      const listed = yield* limited.client("LibraryItems", { sort: newest });
      assert.match(listed.items, [{ decisions: visible, results: [] }]);
      assert.equal(listed.items[0]?.decisions.length, 2);
      assert.deepEqual(
        (yield* dashboard("LibraryItems", { sort: newest, confirmed: true })).items,
        [],
      );
    }),
  ),
);

test(
  "a client saving a new item hears about current items with a similar title in the same project",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, dashboard, saveAs, archive, start, create } = yield* archiveSetup;
      const orchard = randomUUID();
      yield* create(orchard, editor.client, "remote:example.test/orchard");

      const plan = yield* saveAs("Orchard irrigation plan", orchard);
      const archived = yield* saveAs("Orchard irrigation plan, draft", orchard);
      yield* archive(archived);
      yield* saveAs("Orchard tractor costs", orchard);
      yield* saveAs("Orchard irrigation plan");

      const similar = (title: string, client = editor.client, project: string | null = orchard) =>
        start(client, {
          save: randomUUID(),
          to: { _tag: "New", title, project },
          files: describe({ "notes.md": title }),
        }).pipe(Effect.map((progress) => progress.similar));

      assert.match(yield* similar("Orchard irrigation plan (revised)"), [
        { item: plan, title: "Orchard irrigation plan", version: 1 },
      ]);
      assert.equal((yield* similar("Irrigation plan 2"))?.length, 1);
      assert.equal(yield* similar("Orchard pruning rota"), undefined);
      assert.equal(yield* similar("Orchard irrigation plan (revised)", dashboard), undefined);
    }),
  ),
);
