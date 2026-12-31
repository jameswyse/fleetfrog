import { DateTime, Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { assert, test } from "ubqtest";

import { UserId } from "@fleetfrog/protocol/domain/user";
import { SavedPage } from "@fleetfrog/protocol/library/savedPage";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { connect, reply } from "../client/testMcpClient.ts";
import { PreferencesStore } from "../settings/preferencesStore.ts";
import { openSavedPage } from "./savedPages.ts";
import { librarySetup } from "./testLibrary.ts";

const decodeSavedPage = Schema.decodeUnknownSync(SavedPage);

const site = {
  "index.html":
    '<link rel="stylesheet" href="css/site.css"><script src="app.js"></script><h1>Pumps</h1>',
  "about.html": "<h1>About</h1>",
  "css/site.css": "h1 { color: green }",
  "app.js": "document.title = 'Pumps'",
  "drawing.svg": "<svg xmlns='http://www.w3.org/2000/svg' />",
  "photo.png": "photo",
  "manual.pdf": "manual",
  "clip.webm": "clip",
};

const setup = Effect.gen(function* () {
  const library = yield* librarySetup;
  const { request, owner, save, database, sql } = library;
  const saved = yield* save(site);

  const [{ id }] = yield* Schema.decodeUnknownEffect(Schema.Tuple([Schema.Struct({ id: UserId })]))(
    yield* sql`select owner as id from library_items where id=${saved.item}`,
  );

  const describe = (from: string, headers: Record<string, string>) =>
    request(`${from}?page`, { headers }).pipe(
      Effect.flatMap((response) => Effect.promise(() => response.json())),
      Effect.map(decodeSavedPage),
    );

  const openPage = Effect.fnUntraced(function* (from: string, headers: Record<string, string>) {
    const page = yield* describe(from, { ...headers, "sec-fetch-dest": "empty" });
    assert(page._tag === "Page");

    return page;
  });

  const inFrame = (address: string) =>
    request(address, { headers: { "sec-fetch-dest": "iframe", origin: "null" } });

  const setScripts = (libraryScripts: boolean) =>
    PreferencesStore.use((store) => store.update(id, { libraryScripts })).pipe(
      Effect.provide(PreferencesStore.layer.pipe(Layer.provideMerge(database))),
    );

  const files = `/library-files/${saved.item}/1`;
  const openInDashboard = (path = "index.html") => openPage(`${files}/${path}`, { cookie: owner });

  return { ...library, saved, id, files, describe, openPage, openInDashboard, inFrame, setScripts };
});

const policyOf = ({ headers }: Response) =>
  new Map(
    (headers.get("content-security-policy") ?? "").split("; ").map((directive) => {
      const [name = "", ...sources] = directive.split(" ");

      return [name, sources.join(" ")] as const;
    }),
  );

test(
  "a page opens in a frame with its own files, cut off from the hub and every other address",
  liveEffect(() =>
    Effect.gen(function* () {
      const { url, request, openInDashboard, inFrame } = yield* setup;
      const { address, scripts } = yield* openInDashboard();
      assert.equal(scripts, "off");

      const page = yield* inFrame(address);
      const folder = `${url}${address.replace("index.html", "")}`;
      assert.equal(page.headers.get("content-type"), "text/html; charset=utf-8");
      assert.equal(page.headers.get("cache-control"), "no-store");
      assert.equal(page.headers.get("x-frame-options"), "ALLOWALL");
      assert.equal(page.headers.get("referrer-policy"), "no-referrer");
      assert.deepEqual(
        policyOf(page),
        new Map([
          ["sandbox", ""],
          ["default-src", "'none'"],
          ["style-src", `${folder} 'unsafe-inline'`],
          ["img-src", `${folder} data:`],
          ["font-src", `${folder} data:`],
          ["media-src", `${folder} data:`],
          ["base-uri", "'none'"],
          ["form-action", "'none'"],
        ]),
      );
      assert.contains(yield* Effect.promise(() => page.text()), "<h1>Pumps</h1>");

      for (const [path, type] of [
        ["css/site.css", "text/css; charset=utf-8"],
        ["app.js", "text/javascript; charset=utf-8"],
        ["drawing.svg", "image/svg+xml; charset=utf-8"],
      ] as const) {
        const file = yield* request(address.replace("index.html", path), {
          headers: { "sec-fetch-dest": "empty", origin: "null" },
        });

        assert.equal(file.headers.get("content-type"), type);
        assert.equal(file.headers.get("access-control-allow-origin"), "*");
        assert.match(file.headers.get("content-disposition") ?? "", /^attachment/u);
      }
    }),
  ),
);

test(
  "a link in a page opens saved text and pictures, but no drawing, document or video",
  liveEffect(() =>
    Effect.gen(function* () {
      const { openInDashboard, inFrame } = yield* setup;
      const { address } = yield* openInDashboard();

      for (const [path, type, shown] of [
        ["app.js", "text/plain; charset=utf-8", "inline"],
        ["photo.png", "image/png", "inline"],
        ["drawing.svg", "image/svg+xml; charset=utf-8", "attachment"],
        ["manual.pdf", "application/pdf", "attachment"],
        ["clip.webm", "video/webm", "attachment"],
      ] as const) {
        const { headers } = yield* inFrame(address.replace("index.html", path));
        assert.equal(headers.get("content-type"), type);
        assert.equal(headers.get("content-disposition")?.split(";")[0], shown);
        assert.contains(headers.get("content-security-policy") ?? "", "sandbox");
      }
    }),
  ),
);

test(
  "a page's address shows only its source in a tab, and never opens over plain HTTP",
  liveEffect(() =>
    Effect.gen(function* () {
      const { request, owner, files, describe, openInDashboard, inFrame } = yield* setup;
      const { address } = yield* openInDashboard();
      yield* inFrame(address);

      for (const headers of [{ "sec-fetch-dest": "document" }, {}]) {
        const opened = yield* request(address, { headers });
        assert.equal(opened.headers.get("content-type"), "text/plain; charset=utf-8");
        assert.equal(policyOf(opened).get("sandbox"), "");
        assert.equal(yield* Effect.promise(() => opened.text()), site["index.html"]);
      }

      assert.deepEqual(yield* describe(`${files}/index.html`, { cookie: owner }), {
        _tag: "NeedsHttps",
      });
    }),
  ),
);

test(
  "scripts run only for the person who turned them on, and never in a chat",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, saved, openPage, openInDashboard, inFrame, setScripts } = yield* setup;
      const { address: chat } = yield* reader.client("ShowFromLibrary", { ...saved, version: 1 });
      const openInChat = openPage(`${chat}/index.html`, {});

      const sandboxOf = (address: string) =>
        Effect.map(inFrame(address), (page) => policyOf(page).get("sandbox"));

      const before = yield* openInDashboard();
      assert.equal(yield* sandboxOf(before.address), "");
      assert.equal((yield* openInDashboard("about.html")).scripts, "none");

      yield* setScripts(true);
      const linked = yield* inFrame(before.address.replace("index.html", "about.html"));
      assert.equal(policyOf(linked).get("sandbox"), "");
      assert.equal(yield* Effect.promise(() => linked.text()), site["about.html"]);

      const after = yield* openInDashboard();
      assert.equal(after.scripts, "on");
      const policy = policyOf(yield* inFrame(after.address));
      const folder = policy.get("connect-src") ?? "";
      assert.equal(policy.get("sandbox"), "allow-scripts");
      assert.match(folder, /^http:\/\/[^/]+\/library-pages\/[^ ]+\/$/u);
      assert.equal(policy.get("script-src"), `${folder} 'unsafe-inline' 'unsafe-eval'`);
      assert.equal(policy.get("default-src"), "'none'");
      assert.equal(policy.get("img-src"), `${folder} data: blob:`);

      const shown = yield* openInChat;
      assert.equal(shown.scripts, "off");
      assert.equal(yield* sandboxOf(shown.address), "");

      yield* setScripts(false);
      assert.equal(yield* sandboxOf(after.address), "");
    }),
  ),
);

test(
  "a page's address opens one version for an hour, and stops working with the client it was made for",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, editor, saved, save, id, sql, openPage, openInDashboard, inFrame } =
        yield* setup;

      const asked = yield* DateTime.now;
      const other = yield* save(site);
      const { address } = yield* openInDashboard();

      const [, , item = "", version = "", by = "", holder = "", expires = "", signature = ""] =
        address.split("/");

      assert.deepEqual([item, version, by, holder], [saved.item, "1", "person", id]);

      for (const altered of [
        [other.item, version, by, holder, expires, signature],
        [item, "2", by, holder, expires, signature],
        [item, version, "client", holder, expires, signature],
        [item, version, "scripted", holder, expires, signature],
        [item, version, by, editor.id, expires, signature],
        [item, version, by, holder, String(Number(expires) + 1), signature],
        [item, version, by, holder, expires, "wrong"],
      ]) {
        const refused = yield* inFrame(`/library-pages/${altered.join("/")}/index.html`);
        assert.equal(refused.status, 404);
      }

      const isOpenAfter = (minutes: number) =>
        Effect.gen(function* () {
          yield* TestClock.setTime(DateTime.toEpochMillis(asked) + minutes * 60_000);

          return (
            (yield* openSavedPage({ item, version, by, id: holder, expires, signature })) !== null
          );
        }).pipe(Effect.provide(TestClock.layer()), Effect.provideService(SqlClient.SqlClient, sql));

      assert.equal(yield* isOpenAfter(59), true);
      assert.equal(yield* isOpenAfter(61), false);

      const { address: chat } = yield* reader.client("ShowFromLibrary", { item, version: 1 });
      const shown = yield* openPage(`${chat}/index.html`, {});
      assert.equal(shown.address.split("/")[6], chat.split("/")[5]);
      assert.equal((yield* inFrame(shown.address)).status, 200);
      yield* sql`delete from project_grants where id=${reader.id}`;
      assert.equal((yield* inFrame(shown.address)).status, 404);
    }),
  ),
);

test(
  "a page keeps values across versions, separate from the source and chat",
  liveEffect(() =>
    Effect.gen(function* () {
      const {
        dashboard,
        saved,
        save,
        reader,
        editor,
        openInDashboard,
        openPage,
        setScripts,
        inFrame,
        download,
      } = yield* setup;

      const { item } = saved;

      const change = {
        _tag: "Set",
        key: "__proto__",
        value: "</script><p>typed</p>\u0000",
      } as const;

      const update = dashboard("SavePageStorage", { item, change, expectedRevision: 0 });
      assert.equal((yield* Effect.flip(update))._tag, "Denied");
      yield* setScripts(true);
      assert.equal(yield* update, 1);
      const { address, storage } = yield* openInDashboard();
      assert.equal(storage?.item, item);

      const text = (target: string) =>
        inFrame(target).pipe(Effect.flatMap((response) => Effect.promise(() => response.text())));

      const page = yield* text(address);
      assert.notContains(page, "<p>typed</p>");
      assert.contains(page, "\\u003c/script>");
      const source = yield* download(saved, "index.html");
      assert.equal(yield* Effect.promise(() => source.text()), site["index.html"]);

      const chat = yield* reader.client("ShowFromLibrary", { item, version: 1 });
      const shown = yield* openPage(`${chat.address}/index.html`, {});
      assert.equal(shown.storage, undefined);
      assert.notContains(yield* text(shown.address), "typed");

      yield* save(site, { to: { _tag: "Version", item, expectedVersion: 1 } });
      const { call } = yield* connect(editor.env);
      yield* call("library-organize", {
        change: crypto.randomUUID(),
        steps: [{ action: "page", id: item, change: { _tag: "Set", key: "done", value: "yes" } }],
      });
      const read = yield* connect(reader.env);
      assert.match(reply(yield* read.call("library-show", { item, only: "details" })), {
        version: 2,
        pageStorage: [
          [change.key, change.value],
          ["done", "yes"],
        ],
      });
      assert.equal(
        (yield* Effect.flip(reader.client("SavePageStorage", { item, change })))._tag,
        "Denied",
      );
      yield* setScripts(false);
      assert.notContains(yield* text(address), "typed");
      assert.equal((yield* Effect.flip(update))._tag, "Denied");
    }),
  ),
);

test(
  "a stale page or an older dashboard cannot replace a newer checklist",
  liveEffect(() =>
    Effect.gen(function* () {
      const {
        dashboard,
        saved: { item },
        setScripts,
        editor,
      } = yield* setup;

      yield* setScripts(true);

      const tick = (value: string) => ({
        item,
        expectedRevision: 0,
        change: { _tag: "Set", key: "ticks", value } as const,
      });

      assert.equal(yield* dashboard("SavePageStorage", tick("[true,false]")), 1);
      const stale = yield* dashboard("SavePageStorage", tick("[false,true]")).pipe(Effect.result);
      const read = editor.client("LibraryItem", { item });
      assert.deepEqual((yield* read).pageStorage, [["ticks", "[true,false]"]]);
      assert.match(stale, { _tag: "Failure", failure: { _tag: "Conflict" } });

      const clear = { item, change: { _tag: "Clear" } as const };
      assert.equal((yield* Effect.flip(dashboard("SavePageStorage", clear)))._tag, "Denied");
      const repeated = { ...tick("[true,false]"), expectedRevision: 1 };
      assert.equal(yield* dashboard("SavePageStorage", repeated), 1);
      const { call } = yield* connect(editor.env);
      yield* call("library-organize", {
        change: crypto.randomUUID(),
        steps: [
          { action: "page", id: item, change: { _tag: "Set", key: "ticks", value: "[true,true]" } },
        ],
      });
      const older = dashboard("SavePageStorage", { ...clear, expectedRevision: 1 });
      assert.equal((yield* Effect.flip(older))._tag, "Conflict");
      assert.deepEqual((yield* read).pageStorage, [["ticks", "[true,true]"]]);
    }),
  ),
);

test(
  "the item limit applies to the combined values and a refused write leaves them intact",
  liveEffect(() =>
    Effect.gen(function* () {
      const {
        saved: { item },
        editor: { client },
        reader,
        save,
        grant,
        owner,
        project,
      } = yield* setup;

      const set = (key: string) =>
        client("SavePageStorage", { item, change: { _tag: "Set", key, value: "a".repeat(16500) } });

      assert.equal(yield* set("first"), 1);
      assert.equal(yield* set("second"), null);
      const read = reader.client("LibraryItem", { item });
      assert.deepEqual(
        (yield* read).pageStorage?.map(([key]) => key),
        ["first"],
      );
      const other = yield* save(site);
      assert.deepEqual((yield* reader.client("LibraryItem", { item: other.item })).pageStorage, []);
      const limited = yield* grant(owner, "read", [project]);
      assert.equal(
        (yield* Effect.flip(limited.client("LibraryItem", { item })))._tag,
        "LibraryItemMissing",
      );
      yield* client("SavePageStorage", { item, change: { _tag: "Remove", key: "first" } });
      assert.equal(yield* set("second"), 3);
      yield* client("SavePageStorage", { item, change: { _tag: "Clear" } });
      assert.deepEqual((yield* read).pageStorage, []);
    }),
  ),
);
