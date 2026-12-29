import { randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import path from "node:path";

import { Effect, Schema } from "effect";
import { assert, test } from "ubqtest";

import { makeClient } from "@fleetfrog/protocol/dashboard/clientApi";
import { CurrentCaller } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { common, header, line } from "../history/testHistory.ts";
import { readItems } from "./readLibrary.ts";
import { describe, librarySetup, newest, sha256 } from "./testLibrary.ts";

import type { LibraryRead } from "@fleetfrog/protocol/library/libraryItem";

type Reads = LibraryRead["Items"];

test(
  "listing items skips unrelated session receipts",
  liveEffect(() =>
    Effect.gen(function* () {
      const { dashboard, save, sql, database, machineId } = yield* librarySetup;
      const id = randomUUID();
      yield* save({ "other.txt": "Other" }, { client: dashboard });
      const { item } = yield* save({ "report.txt": "Report" }, { client: dashboard, id });

      const [account] = yield* sql`select owner from library_items where id=${item}`.pipe(
        Effect.flatMap(
          Schema.decodeUnknownEffect(Schema.Tuple([Schema.Struct({ owner: UserId })])),
        ),
      );

      yield* sql`with sessions as (
          insert into history_sessions(owner,session,machine,events,target)
          select ${account.owner},gen_random_uuid(),${machineId},1200,1200 from generate_series(1,12)
          returning owner,session
        )
        insert into history_events(owner,session,ordinal,kind,details,record_receipts)
        select owner,session,n,'context','{}',case when n=0 then array['written:'||session] end
        from sessions,generate_series(0,1199) n`;
      yield* sql`update history_events set record_receipts=array[${"written:" + id}::text]
        where ordinal=0 and session=(select session from history_sessions limit 1)`;
      yield* sql`analyze history_events`;
      yield* sql`analyze history_sessions`;

      yield* Effect.gen(function* () {
        const eventsRead = sql`select (seq_tup_read+idx_tup_fetch)::integer as read
          from pg_stat_xact_user_tables where relid='history_events'::regclass`.pipe(
          Effect.map(([events]) => Number(events?.read)),
        );

        const before = yield* eventsRead;
        const page = yield* readItems({ sort: newest });
        assert.equal(page.items.length, 2);
        assert.equal(page.items.find((row) => row.item === item)?.source?.machine, machineId);

        const read = (yield* eventsRead) - before;
        assert(read > 0 && read < 12, `${read} events were read`);
      }).pipe(
        sql.withTransaction,
        Effect.provideService(
          CurrentCaller,
          CurrentCaller.of({
            _tag: "Owner",
            role: "admin",
            owner: account.owner,
            projects: Effect.succeed("all"),
            history: Effect.succeed("all"),
            write: Effect.void,
          }),
        ),
        Effect.provide(database),
      );
    }),
  ),
);

test(
  "every sort pages through each item once, and Previous and Next follow the same order",
  liveEffect(() =>
    Effect.gen(function* () {
      const { dashboard, save, sql } = yield* librarySetup;
      const { item: template } = yield* save({ "a.txt": "a" }, { client: dashboard });

      yield* sql`with items as (
          insert into library_items(owner,title,last_version)
          select i.owner,case n%5 when 0 then 'ÉCLAIR' else 'Item '||n%20 end,1
          from library_items i,generate_series(1,70) n where i.id=${template} returning id
        ), numbered as (select id,row_number() over (order by id) as n from items), versions as (
          insert into library_versions(save_id,item_id,number,expected,request,kind,lead,saved_at)
          select gen_random_uuid(),id,1,0,'',case when n%2=0 then 'image' else 'document' end,0,
            timestamptz '2026-12-01'+(n%7)*interval '1 second' from numbered returning save_id
        )
        insert into library_files(save_id,position,path,size,sha256,received)
        select save_id,position,position||'.txt',10,'0',true from (
          select save_id,1+row_number() over (order by save_id)%3 as files from versions
        ) v,generate_series(0,v.files-1) position`;

      const sorts = (["saved", "title", "size", "files"] as const).flatMap((by) => [
        { by, descending: true },
        { by, descending: false },
      ]);

      const pagesOnce = Effect.fnUntraced(function* (sort: Reads["sort"]) {
        const read: Reads = { sort, kinds: ["image", "document"] };
        const first = yield* dashboard("LibraryItems", read);
        assert(first.next);
        const rest = yield* dashboard("LibraryItems", { ...read, after: first.next });
        assert.equal(rest.next, null);
        const order = [...first.items, ...rest.items].map(({ item }) => item);
        assert.equal(order.length, 71);
        assert.equal(new Set(order).size, 71);

        for (const position of [1, 60, 61, 71]) {
          const item = order[position - 1];
          assert(item);
          assert.deepEqual(yield* dashboard("LibraryNeighbours", { ...read, item }), {
            previous: order[position - 2] ?? null,
            next: order[position] ?? null,
            position,
            total: 71,
          });
        }
      });

      yield* Effect.forEach(sorts, pagesOnce, { concurrency: 4, discard: true });

      const { items } = yield* dashboard("LibraryItems", { sort: newest, kinds: ["image"] });

      const outside = yield* dashboard("LibraryNeighbours", {
        sort: newest,
        kinds: ["image"],
        item: template,
      });

      assert.deepEqual(outside, {
        previous: null,
        next: items[0]?.item ?? null,
        position: null,
        total: 35,
      });
    }),
  ),
);

test(
  "search finds titles, file names and text, and filters by project and kind",
  liveEffect(() =>
    Effect.gen(function* () {
      const { dashboard, save, project } = yield* librarySetup;

      const saveAs = (title: string, contents: Record<string, string>, to: string | null = null) =>
        save(contents, { to: { _tag: "New", title, project: to } });

      const plan = yield* saveAs(
        "Garden plan",
        { "plan.md": "Plant 50% more heron grass" },
        project,
      );

      const tasks = yield* saveAs("Jobs", { "jobs.md": "# Jobs\n\n- [x] Measure\n- [ ] Print\n" });
      const model = yield* saveAs("Lid", { "heron-lid.stl": "solid", "notes.txt": "Print slowly" });

      const find = (input: Omit<Reads, "sort">) =>
        dashboard("LibraryItems", { ...input, sort: { by: "title", descending: false } }).pipe(
          Effect.map(({ items }) => items.map(({ item }) => item)),
        );

      assert.deepEqual(yield* find({ text: "heron" }), [plan.item, model.item]);
      assert.deepEqual(yield* find({ text: "50% MORE" }), [plan.item]);
      assert.deepEqual(yield* find({ text: "50_ more" }), []);
      assert.deepEqual(yield* find({ text: "jo" }), [tasks.item]);
      assert.deepEqual(yield* find({ kinds: ["tasks"] }), [tasks.item]);
      assert.deepEqual(yield* find({ projects: [project] }), [plan.item]);
      assert.deepEqual(yield* find({ projects: [null] }), [tasks.item, model.item]);
      assert.deepEqual(yield* find({ projects: [null, project], text: "print" }), [
        tasks.item,
        model.item,
      ]);
      assert.deepEqual(yield* find({ to: "2020-01-01T00:00:00Z" }), []);
      assert.match(yield* dashboard("LibraryCounts", { text: "heron" }), [
        { kind: "document", project, folder: null, machine: null, items: 1 },
        { kind: "model", project: null, folder: null, machine: null, items: 1 },
      ]);
    }),
  ),
);

test(
  "a file's checksum finds every item that has it, with the newest version that isn't in the trash",
  liveEffect(() =>
    Effect.gen(function* () {
      const { dashboard, save, project, grant, owner } = yield* librarySetup;
      const plug = "solid plug";

      const lid = yield* save(
        { "lid.stl": "solid lid", "plug.stl": plug },
        { to: { _tag: "New", title: "Lid", project } },
      );

      const next = (expectedVersion: number, contents: Record<string, string>) =>
        save(contents, { to: { _tag: "Version", item: lid.item, expectedVersion } });

      yield* next(1, { "lid.stl": "solid lid 2", "parts/plug.stl": plug });
      yield* next(2, { "lid.stl": "solid lid 3" });
      const spare = yield* save({ "spare.stl": plug });

      const find = (content: string, filter: Omit<Reads, "sort"> = {}, reader = dashboard) =>
        reader("LibraryItems", { sort: newest, sha256: sha256(content), ...filter }).pipe(
          Effect.map(({ items }) =>
            items.map(({ item, version, match }) => [item, version, match?.version, match?.path]),
          ),
        );

      const inSpare = [spare.item, 1, 1, "spare.stl"];
      assert.deepEqual(yield* find(plug), [inSpare, [lid.item, 3, 2, "parts/plug.stl"]]);
      assert.deepEqual(yield* find("solid lid 3"), [[lid.item, 3, 3, "lid.stl"]]);
      assert.deepEqual(yield* find("solid heron"), []);

      yield* dashboard("TrashFromLibrary", { item: lid.item, version: 2 });
      const inLid = [lid.item, 3, 1, "plug.stl"];
      assert.deepEqual(yield* find(plug, { projects: [project] }), [inLid]);

      const limited = yield* grant(owner, "read", [project]);
      assert.deepEqual(yield* find(plug, {}, limited.client), [inLid]);

      yield* dashboard("ArchiveLibraryItem", { item: lid.item });
      assert.deepEqual(yield* find(plug), [inSpare]);
      assert.deepEqual(yield* find(plug, { archived: true }), [inLid]);
    }),
  ),
);

test(
  "a search puts the best matches first, each with the line that matched, and pages in that order",
  liveEffect(() =>
    Effect.gen(function* () {
      const { dashboard, save } = yield* librarySetup;

      const saveAs = (title: string, contents: Record<string, string>) =>
        save(contents, { client: dashboard, to: { _tag: "New", title, project: null } }).pipe(
          Effect.map(({ item }) => item),
        );

      const exact = yield* saveAs("Heron grass", { "a.md": "Planting" });
      const titled = yield* saveAs("Care of heron grass", { "a.md": "Watering" });
      const reversed = yield* saveAs("Grass for the heron", { "a.md": "Seeds" });

      const file = yield* saveAs("Drawings", {
        "a.md": "Plans for a heron",
        "heron grass.svg": "<svg/>",
      });

      const nearly = yield* saveAs("Sketches", {
        "a.md": "Plans",
        "grass-for-heron.svg": "<svg/>",
      });

      const often = yield* saveAs("Pond", {
        "heron.png": "",
        "a.md": "Heron grass\n\nHeron grass\n\nHeron grass",
      });

      const page = yield* saveAs("Beds", {
        "a.html":
          "<style>.lawn{}</style><p>Beside the bed</p><p>Cut the HERON <b>grass</b> &amp; reeds</p><script>lawn()</script>",
      });

      const scattered = yield* saveAs("Paths", { "a.md": "The heron stands\nbeside the grass" });
      yield* saveAs("Only one word", { "a.md": "A heron" });

      const read = { text: "heron grass", sort: newest } as const;
      const found = yield* dashboard("LibraryItems", read);

      assert.deepEqual(
        found.items.map(({ item, match }) => ({ item, match })),
        [
          { item: exact, match: undefined },
          { item: titled, match: undefined },
          { item: reversed, match: undefined },
          { item: nearly, match: { version: 1, path: "grass-for-heron.svg", line: null } },
          { item: file, match: { version: 1, path: "a.md", line: "Plans for a heron" } },
          { item: often, match: { version: 1, path: "a.md", line: "Heron grass" } },
          {
            item: page,
            match: { version: 1, path: "a.html", line: "Cut the HERON grass & reeds" },
          },
          { item: scattered, match: { version: 1, path: "a.md", line: "The heron stands" } },
        ],
      );
      assert.deepEqual((yield* dashboard("LibraryItems", { ...read, text: "lawn" })).items, []);

      const order = found.items.map(({ item }) => item);
      let after: Reads["after"];

      for (const [index, item] of order.entries()) {
        const { items, next } = yield* dashboard("LibraryItems", {
          ...read,
          limit: 1,
          ...(after && { after }),
        });

        assert.deepEqual(
          items.map((shown) => shown.item),
          [item],
        );
        assert.deepEqual(yield* dashboard("LibraryNeighbours", { ...read, item }), {
          previous: order[index - 1] ?? null,
          next: order[index + 1] ?? null,
          position: index + 1,
          total: order.length,
        });
        after = next ?? undefined;
      }

      assert.equal(after, undefined);

      const byTitle = yield* dashboard("LibraryItems", {
        text: read.text,
        sort: { by: "title", descending: false },
      });

      assert.deepEqual(
        byTitle.items.map(({ item }) => item),
        [page, titled, file, reversed, exact, scattered, often, nearly],
      );
    }),
  ),
);

test(
  "a matching line is cut between words when it is long",
  liveEffect(() =>
    Effect.gen(function* () {
      const { dashboard, save } = yield* librarySetup;
      const filler = "word ".repeat(60).trim();
      yield* save({ "a.md": `Heading\n${filler} 🐸 heron ${filler}\nEnd` }, { client: dashboard });

      const { items } = yield* dashboard("LibraryItems", { text: "heron", sort: newest });
      const shown = items[0]?.match?.line ?? "";
      assert.match(shown, /^…(?:word )+🐸 heron(?: word)+…$/u);
      assert(shown.length < 180);

      const counts = "3,".repeat(100);
      yield* save({ "a.json": `[${counts}"egret",${counts}4]` }, { client: dashboard });
      const packed = yield* dashboard("LibraryItems", { text: "egret", sort: newest });
      assert.match(packed.items[0]?.match?.line ?? "", /^…[3,]{60,}"egret"[3,]{60,}…$/u);
    }),
  ),
);

test(
  "a version links to the collected session that saved it, and only for readers of that session",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, reader, dashboard, start, put, history, machineId, key, position, sql } =
        yield* librarySetup;

      const save = randomUUID();
      const contents = { "report.md": "Report" };

      const { address, item } = yield* start(editor.client, {
        save,
        to: { _tag: "New", title: "Report", project: null },
        files: describe(contents),
      });

      yield* put(address, "report.md", contents["report.md"]);

      yield* sql`update library_versions set reported_origin=jsonb_build_object('app','Editor','machine',gen_random_uuid()) where save_id=${save}`;

      const pieces = [
        header,
        line({
          ...common,
          kind: "result",
          call: "one",
          body: JSON.stringify({ item, save, status: "SavingToLibrary", files: 1 }),
        }),
        line({
          ...common,
          kind: "result",
          call: "two",
          body: JSON.stringify({
            receipt: { item, save, status: "SavedToLibrary" },
            link: `https://hub.example.com/library/${item}`,
            uploads: [{ path: "report.md", address }],
          }),
        }),
      ];

      const list = { sort: newest };
      assert.match(yield* dashboard("LibraryItems", list), { items: [{ source: null }] });
      const batch = { ...key, position, target: 2, pieces: pieces.slice(0, 2) };
      yield* history.append(machineId, { ...batch, session: randomUUID() });
      assert.match(yield* dashboard("LibraryItems", list), { items: [{ source: null }] });
      yield* history.append(machineId, { ...batch, target: 3, pieces });

      const linked = {
        source: { session: key.session, tool: "codex", machine: machineId, from: 2 },
      } as const;

      assert.match(yield* reader.client("LibraryItems", { ...list, machines: [machineId] }), {
        items: [linked],
      });
      assert.match(yield* dashboard("LibraryItem", { item }), { versions: [linked] });
      assert.match(yield* dashboard("LibraryCounts", {}), [{ machine: machineId, items: 1 }]);
      assert.deepEqual((yield* dashboard("LibraryItems", { ...list, machines: [null] })).items, []);
      assert.match(yield* editor.client("LibraryItems", list), { items: [{ source: null }] });
    }),
  ),
);

test(
  "a result keeps pointing at the exact version it was about, and only for people who can see both",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, dashboard, grant, owner, signIn, url, create, project, save } =
        yield* librarySetup;

      const { client } = editor;
      const lid = { "lid.stl": "solid" };
      const { item } = yield* save(lid);
      yield* save(lid, { to: { _tag: "Version", item, expectedVersion: 1 } });
      const first = { item, version: 1 };

      const result = (title: string, library = first, projectId = project) => ({
        projectId,
        commandId: randomUUID(),
        kind: "result" as const,
        title,
        library,
      });

      const fits = result("The lid fits");
      const { recordId } = yield* client("Record", fits);
      assert.match(yield* client("Record", fits), { recordId, status: "Unchanged" });
      const moved = { ...fits, library: { item, version: 2 } };
      assert.equal((yield* Effect.flip(client("Record", moved)))._tag, "Conflict");

      const stranger = yield* makeClient({ url, headers: { cookie: yield* signIn("other") } });
      const theirs = yield* save(lid, { client: stranger });

      for (const library of [
        { item, version: 3 },
        { item: theirs.item, version: 1 },
      ]) {
        assert.equal(
          (yield* Effect.flip(client("Record", result("Unknown", library))))._tag,
          "LibraryVersionMissing",
        );
      }

      const about = (reader: typeof client, projectId = project) =>
        reader("ReadRecords", { projectId }).pipe(
          Effect.map((records) => records.map(({ library }) => library)),
        );

      const pointed = { ...first, title: "Lid drawing" };
      const claimed = { record: recordId, title: "The lid fits", confirmed: false };
      const items = { sort: newest };
      assert.deepEqual(yield* about(client), [pointed]);
      assert.match(yield* client("LibraryItem", { item }), {
        versions: [{ version: 2, results: [] }, { results: [claimed] }],
      });
      assert.match(yield* client("LibraryItems", items), {
        items: [{ version: 2, results: [{ ...claimed, version: 1 }] }],
      });

      yield* dashboard("ConfirmRecord", { projectId: project, recordId });
      const jams = result("The new lid jams", { item, version: 2 });
      const newer = yield* client("Record", jams);
      assert.match(yield* client("LibraryItem", { item }), {
        versions: [{ version: 2 }, { results: [{ ...claimed, confirmed: true }] }],
      });
      assert.match(yield* client("LibraryItems", items), {
        items: [
          {
            results: [
              { record: newer.recordId, title: "The new lid jams", version: 2 },
              { ...claimed, confirmed: true, version: 1 },
            ],
          },
        ],
      });
      yield* client("Record", { ...result("The new lid fits"), replaces: newer.recordId });
      assert.match(yield* client("LibraryItems", items), {
        items: [
          {
            results: [
              { title: "The new lid fits", confirmed: false, version: 1 },
              { title: "The lid fits", confirmed: true, version: 1 },
            ],
          },
        ],
      });

      const other = randomUUID();
      yield* create(other, client, "remote:example.test/other");

      const limited = yield* grant(owner, "read", [project]);

      assert.deepEqual(yield* about(limited.client), [null, null]);
      yield* dashboard("EditLibraryItem", { item, project });
      yield* client("Record", result("Hidden from the reader", first, other));

      const titles = (reader: typeof client) =>
        reader("LibraryItem", { item }).pipe(
          Effect.map(({ versions }) => versions.map(({ results }) => results.map((r) => r.title))),
        );

      const visible = ["The new lid fits", "The lid fits"];
      assert.deepEqual(yield* titles(limited.client), [[], visible]);
      assert.deepEqual(yield* titles(client), [[], ["Hidden from the reader", ...visible]]);

      yield* dashboard("TrashFromLibrary", first);
      assert.deepEqual(yield* about(client, other), [null]);
      assert.equal(
        (yield* Effect.flip(client("Record", result("Too late"))))._tag,
        "LibraryVersionMissing",
      );
      assert.match(yield* client("Record", fits), { recordId, status: "Unchanged" });
      yield* dashboard("RestoreToLibrary", first);
      assert.deepEqual(yield* about(client, other), [pointed]);
      yield* dashboard("TrashFromLibrary", first);
      yield* dashboard("EraseFromLibrary", first);
      assert.deepEqual(yield* about(client, other), [null]);
      assert.match(yield* client("Record", fits), { recordId, status: "Unchanged" });
      const changed = { ...fits, library: { item, version: 76 } };
      assert.equal((yield* Effect.flip(client("Record", changed)))._tag, "Conflict");
    }),
  ),
);

test(
  "a search for confirmed results finds the version the owner confirmed, not the newest one",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, dashboard, grant, owner, create, project, save, sql } = yield* librarySetup;
      const { client } = editor;

      const { item } = yield* save(
        { "lid.stl": "solid", "notes.md": "0.4 mm of clearance" },
        { to: { _tag: "New", title: "Pond case", project } },
      );

      const addVersion = (expectedVersion: number) =>
        save(
          { "cover.pdf": "cover", "notes.md": "No clearance left" },
          { kind: "document", to: { _tag: "Version", item, expectedVersion } },
        );

      yield* addVersion(1);
      yield* addVersion(2);
      yield* save({ "lid.stl": "solid" }, { to: { _tag: "New", title: "Spare lid", project } });

      const record = (title: string, version: number, about = {}) =>
        client("Record", {
          projectId: project,
          commandId: randomUUID(),
          kind: "result",
          title,
          library: { item, version },
          ...about,
        });

      const confirm = (recordId: string, projectId = project) =>
        dashboard("ConfirmRecord", { projectId, recordId });

      const find = (filter: Omit<Reads, "sort"> = {}, reader = client) =>
        reader("LibraryItems", { sort: newest, confirmed: true, ...filter }).pipe(
          Effect.map(({ items }) =>
            items.map((found) => ({
              item: found.item,
              latest: found.version,
              results: found.results.map(({ title, version }) => [title, version]),
            })),
          ),
        );

      const found = (...results: Array<[string, number]>) => [{ item, latest: 3, results }];

      const fits = yield* record("The plug fits", 1);
      assert.deepEqual(yield* find(), []);
      yield* confirm(fits.recordId);
      assert.deepEqual(yield* find(), found(["The plug fits", 1]));

      yield* record("Fits even better", 3);
      const both = found(["Fits even better", 3], ["The plug fits", 1]);
      assert.deepEqual(yield* find(), both);

      for (const filter of [
        { text: "plug" },
        { text: "lid.stl" },
        { text: "mm of clearance" },
        { text: "pond" },
        { kinds: ["model"] },
        { sha256: sha256("solid") },
      ] as const) {
        assert.deepEqual(yield* find(filter), both);
      }

      const measured = { sort: newest, confirmed: true, text: "clearance" } as const;
      assert.match(yield* client("LibraryItems", measured), {
        items: [{ match: { version: 1, path: "notes.md", line: "0.4 mm of clearance" } }],
      });
      assert.deepEqual(yield* find({ text: "cover.pdf" }), []);
      assert.deepEqual(yield* find({ text: "even better" }), []);
      assert.deepEqual(yield* find({ kinds: ["document"] }), []);
      assert.deepEqual(yield* find({ sha256: sha256("cover") }), []);

      const jams = yield* record("The plug jams", 2);
      yield* confirm(jams.recordId);
      assert.deepEqual(yield* find(), found(["The plug jams", 2], ["The plug fits", 1]));

      assert.match(
        yield* client("LibraryItems", { ...measured, text: "no clearance", kinds: ["model"] }),
        { items: [{ match: { version: 1, path: "notes.md", line: "0.4 mm of clearance" } }] },
      );

      yield* record("Measured it wrongly", 2, { replaces: jams.recordId });
      assert.deepEqual(yield* find(), found(["Measured it wrongly", 2], ["The plug fits", 1]));

      const elsewhere = randomUUID();
      yield* create(elsewhere, client, "remote:example.test/elsewhere");

      const limited = yield* grant(owner, "read", [project]);

      const hidden = yield* record("Hidden heron", 3, { projectId: elsewhere });
      yield* confirm(hidden.recordId, elsewhere);
      assert.deepEqual(
        yield* find({ text: "heron" }),
        found(["Hidden heron", 3], ["The plug fits", 1]),
      );
      assert.deepEqual(yield* find({ text: "heron" }, limited.client), []);
      assert.deepEqual(
        yield* find({}, limited.client),
        found(["Measured it wrongly", 2], ["The plug fits", 1]),
      );

      yield* dashboard("EditLibraryItem", { item, project: elsewhere });
      assert.deepEqual(yield* find({}, limited.client), []);
      yield* dashboard("EditLibraryItem", { item, project });

      yield* sql`update library_files f set missing=true from library_versions v
        where v.save_id=f.save_id and v.item_id=${item} and v.number=1 and f.path='lid.stl'`;
      assert.match(yield* client("LibraryItems", { sort: newest, confirmed: true }), {
        items: [
          {
            filesMissing: false,
            results: [
              { version: 3, filesMissing: false },
              { version: 1, filesMissing: true },
            ],
          },
        ],
      });

      yield* dashboard("TrashFromLibrary", { item, version: 1 });
      assert.deepEqual(yield* find({}, limited.client), []);
      assert.deepEqual(yield* find(), found(["Hidden heron", 3]));

      const { item: mentions } = yield* save(
        { "notes.md": "No hidden heron here" },
        { to: { _tag: "New", title: "Bird list", project } },
      );

      const listed = yield* client("Record", {
        projectId: project,
        commandId: randomUUID(),
        kind: "result",
        title: "Every bird counted",
        library: { item: mentions, version: 1 },
      });

      yield* confirm(listed.recordId);
      assert.deepEqual(
        (yield* find({ text: "hidden heron" })).map(({ item: ranked }) => ranked),
        [item, mentions],
      );
    }),
  ),
);

test(
  "deleting a project keeps its items, and deleting an account erases its items and files",
  liveEffect(() =>
    Effect.gen(function* () {
      const {
        dashboard,
        request,
        start,
        save,
        project,
        rpc,
        owner,
        users,
        sessions,
        signIn,
        sql,
        libraryDirectory,
        libraryUpkeep,
      } = yield* librarySetup;

      const { item } = yield* save(
        { "report.md": "Report" },
        { to: { _tag: "New", title: "Report", project } },
      );

      const deletion = { _tag: "Delete", projectId: project, commandId: randomUUID(), revision: 2 };
      assert.equal((yield* rpc(owner, deletion)).outcome, "Success");
      assert.match(yield* dashboard("LibraryItem", { item }), { project: null, title: "Report" });

      const [account] = yield* sql`select id from users`.pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Schema.Tuple([Schema.Struct({ id: UserId })]))),
      );

      const { address } = yield* start(dashboard, {
        save: randomUUID(),
        to: { _tag: "New", title: "Recording", project: null },
        files: [{ path: "recording.bin", size: 8 * 1024 * 1024 }],
      });

      yield* request(`${address}/recording.bin`, { method: "PUT", body: "partial" });

      yield* signIn("other");
      yield* users.remove(account.id, sessions.endForUser(account.id));
      yield* libraryUpkeep.sweep;
      assert.deepEqual(yield* sql`select 1 from library_files`, []);
      assert.deepEqual(
        yield* Effect.promise(() => fs.readdir(path.join(libraryDirectory, "incoming"))),
        [],
      );
      assert.deepEqual(
        yield* Effect.promise(() => fs.readdir(path.join(libraryDirectory, "items"))),
        [],
      );
    }),
  ),
);

test(
  "a save is refused before anything is sent when a file is over the limit or storage would fill",
  liveEffect(() =>
    Effect.gen(function* () {
      const { dashboard, librarySettings } = yield* librarySetup;

      const start = (size: number, files = 1) =>
        dashboard("StartLibrarySave", {
          save: randomUUID(),
          to: { _tag: "New", title: "Recording", project: null },
          files: [
            { path: "0.mp4", size },
            ...Array.from({ length: files - 1 }, (_, index) => ({
              path: `${index + 1}.mp4`,
              size,
            })),
          ],
        });

      assert.match(yield* Effect.flip(start(2_000_000_001)), {
        _tag: "LibraryFileTooLarge",
        path: "0.mp4",
        limit: 2_000_000_000,
      });
      const terabyte = 1_000_000_000_000;
      yield* librarySettings.update({ maximumFileBytes: terabyte });
      assert.equal((yield* Effect.flip(start(terabyte, 1000)))._tag, "LibraryFull");
      assert.match(yield* start(1), { _tag: "Uploading" });
    }),
  ),
);

test(
  "a save can name a thousand files with long paths",
  liveEffect(() =>
    Effect.gen(function* () {
      const { dashboard, start } = yield* librarySetup;
      const folder = `${"f".repeat(240)}/${"g".repeat(240)}/${"h".repeat(240)}`;
      const file = (index: number) => ({ path: `${folder}/${index}.txt`, size: 1 });

      const { waiting } = yield* start(dashboard, {
        save: randomUUID(),
        to: { _tag: "New", title: "Archive", project: null },
        files: [file(0), ...Array.from({ length: 999 }, (_, index) => file(index + 1))],
      });

      assert.equal(waiting.length, 1000);
    }),
  ),
);
