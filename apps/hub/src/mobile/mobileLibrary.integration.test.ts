import { randomBytes, randomUUID } from "node:crypto";

import { type Layer, DateTime, Effect, Schema, type Scope } from "effect";
import { HttpRouter } from "effect/http";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import {
  MobileLibraryItemV1,
  MobileLibraryPageV1,
  MobileLibraryRecentV1,
} from "@fleetfrog/protocol/dashboard/mobileLibraryV1";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { readRecent } from "../library/browseLibrary.ts";
import { eraseFromLibrary } from "../library/eraseItems.ts";
import { libraryReader } from "../library/libraryAccess.ts";
import { commentOnLibrary } from "../library/libraryComments.ts";
import { LibraryStorage } from "../library/libraryStorage.ts";
import { markOpened, recordOpened } from "../library/openEntry.ts";
import {
  barn,
  newFolder,
  orchard,
  organize,
  owner,
  save,
  treeLibrary,
} from "../library/testTree.ts";
import { findFile } from "../library/versionFiles.ts";
import { disconnectDevice } from "./connectedDevices.ts";
import { MobileLibraryRoutes } from "./mobileLibraryRoutes.ts";
import { mobileSessionHash } from "./mobileSessions.ts";

const origin = "https://pond.example.test";
const library = "/mobile/v1/library";

const device = Effect.fnUntraced(function* (user: UserId) {
  const sql = yield* SqlClient.SqlClient;
  const secret = randomBytes(32).toString("base64url");
  const id = randomUUID();
  const now = yield* DateTime.now;
  const created = DateTime.formatIso(now);
  const expires = DateTime.formatIso(DateTime.add(now, { days: 30 }));
  yield* sql`insert into dashboard_sessions(token_hash,user_id,created_at,expires_at,device_id,device_label)
    values (${mobileSessionHash(origin, secret)},${user},${created},${expires},${id},'Phone')`;

  return { id, secret };
});

const setup = Effect.gen(function* () {
  const context = yield* Effect.context<Layer.Success<typeof treeLibrary>>();

  const routes = yield* Effect.acquireRelease(
    Effect.sync(() => HttpRouter.toWebHandler(MobileLibraryRoutes, { disableLogger: true })),
    (server) => Effect.promise(() => server.dispose()),
  );

  const signedIn = yield* device(owner);

  const request = (path: string, init?: RequestInit, secret: string | null = signedIn.secret) =>
    Effect.promise(() => {
      const headers = new Headers(init?.headers);
      headers.set("host", "pond.example.test");
      headers.set("x-forwarded-proto", "https");

      if (secret) {
        headers.set("authorization", "Bearer " + secret);
      }

      return routes.handler(new Request(origin + path, { ...init, headers }), context);
    });

  return { request, signedIn };
});

const run = <A, E>(
  body: () => Effect.Effect<A, E, Scope.Scope | Layer.Success<typeof treeLibrary>>,
) => liveEffect(() => body().pipe(Effect.provide(treeLibrary)));

const readJson = <S extends Schema.ConstraintDecoder<unknown>>(schema: S) =>
  Effect.fnUntraced(function* (response: Response) {
    assert.equal(response.status, 200);
    assert(response.headers.get("fleetfrog-expires-at"));

    return yield* Schema.decodeUnknownEffect(schema)(yield* Effect.promise(() => response.json()));
  });

const page = readJson(MobileLibraryPageV1);
const recent = readJson(MobileLibraryRecentV1);
const item = readJson(MobileLibraryItemV1);

const assertUnavailable = Effect.fnUntraced(function* (response: Response) {
  assert.equal(response.status, 404);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(
    yield* Effect.promise(() => response.text()),
    '{"reason":"LibraryItemUnavailable"}',
  );
});

interface SearchInput {
  readonly q?: string;
  readonly kinds?: readonly string[];
  readonly projects?: readonly string[];
  readonly after?: string;
}

const searchBody = (body: SearchInput) => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

const projectRecent = (id: string) => `/mobile/v1/projects/${id}/library/recent`;
const folderPage = (id: string) => `${library}/folders/${id}`;
const itemDetails = (id: string) => `${library}/items/${id}`;

const atCursor = (path: string, next: string) => `${path}?after=${encodeURIComponent(next)}`;

test(
  "mobile Recent keeps the web's activity order and folded saves",
  run(() =>
    Effect.gen(function* () {
      const { request } = yield* setup;
      const folder = yield* newFolder("Reports", { in: { project: orchard } });
      const into = { folder };

      const {
        files: [opened, shown, archived, trashed],
      } = yield* save(
        {
          "opened.md": "Opened",
          "shown.md": "Shown",
          "archived.md": "Archived",
          "trashed.md": "Trashed",
        },
        { into },
      );

      assert(opened && shown && archived && trashed);

      const { files: newer } = yield* save(
        { "first.md": "First", "second.md": "Second" },
        { into },
      );

      yield* markOpened({ id: opened.id });
      yield* recordOpened(shown.id, "chat");
      yield* recordOpened(archived.id, "chat");
      yield* markOpened({ id: trashed.id });
      yield* organize({ _tag: "Archive", id: archived.id }, { _tag: "Trash", id: trashed.id });

      const web = yield* readRecent();
      assert.deepEqual(
        web.map(({ why }) => why),
        ["shown", "opened", "saved"],
      );
      assert.deepEqual(
        web[0]?.entries.map(({ id }) => id),
        [shown.id],
      );
      assert.deepEqual(
        web[1]?.entries.map(({ id }) => id),
        [opened.id],
      );
      assert.deepEqual(
        web[2]?.entries.map(({ id }) => id).toSorted(),
        newer.map(({ id }) => id).toSorted(),
      );

      const actual = yield* recent(yield* request(`${library}/recent`));
      assert.match(actual, {
        rows: web.map(({ at, why, entries }) => ({
          at,
          why,
          entries: entries.map(({ id, name, project, path }) => ({ id, name, project, path })),
        })),
      });

      const project = yield* page(yield* request(projectRecent(orchard)));
      assert.deepEqual(
        project.rows
          .slice(0, 2)
          .map(({ id }) => id)
          .toSorted(),
        newer.map(({ id }) => id).toSorted(),
      );
    }),
  ),
);

test(
  "Library keeps project recent files, folders and search stable after a new save",
  run(() =>
    Effect.gen(function* () {
      const { request } = yield* setup;
      const folder = yield* newFolder("Maps", { in: { project: orchard } });
      yield* newFolder("Boat", { in: { project: barn } });

      const files = Object.fromEntries(
        Array.from({ length: 51 }, (_, index) => {
          const name = `coast-${String(index + 1).padStart(2, "0")}.md`;

          return [name, "A coastal survey"];
        }),
      );

      const { files: saved } = yield* save(files, { into: { folder } });
      const roots = yield* page(yield* request(`${library}/folders`));
      assert.deepEqual(
        roots.rows.map(({ name }) => name),
        ["Barn", "Orchard"],
      );
      const root = roots.rows.find(({ project }) => project === orchard);
      assert(root);
      assert.match(yield* page(yield* request(folderPage(root.id))), {
        rows: [{ id: folder, folder: { keepTogether: false, files: 51 } }],
      });

      const contents = yield* page(yield* request(folderPage(folder)));
      const forProject = yield* page(yield* request(projectRecent(orchard)));
      const search = { q: "coast", kinds: ["document"], projects: [orchard] };
      const matches = yield* page(yield* request(`${library}/search`, searchBody(search)));
      assert(contents.next && forProject.next && matches.next);
      assert.deepEqual(
        contents.rows.map(({ name }) => name),
        Object.keys(files).slice(0, 50),
      );
      assert.equal(forProject.rows.length, 50);
      assert.deepEqual(yield* page(yield* request(projectRecent(barn))), { rows: [], next: null });
      assert.equal((yield* request(projectRecent(randomUUID()))).status, 404);

      const added = yield* save({ "coast-00.md": "A new coastal survey" }, { into: { folder } });
      const addedId = added.files[0]?.id;
      assert(addedId);
      assert.equal((yield* page(yield* request(projectRecent(orchard)))).rows[0]?.id, addedId);

      const rest = yield* page(yield* request(atCursor(folderPage(folder), contents.next)));
      assert.match(rest, { rows: [{ name: "coast-51.md" }], next: null });

      const moreProject = yield* page(
        yield* request(atCursor(projectRecent(orchard), forProject.next)),
      );

      const moreMatches = yield* page(
        yield* request(`${library}/search`, searchBody({ ...search, after: matches.next })),
      );

      for (const [first, last] of [
        [forProject, moreProject],
        [matches, moreMatches],
      ] as const) {
        assert.deepEqual(
          [...first.rows, ...last.rows].map(({ id }) => id).toSorted(),
          saved.map(({ id }) => id).toSorted(),
        );
        assert.equal(last.next, null);
      }

      assert.equal((yield* request(atCursor(folderPage(folder), contents.next + "a"))).status, 400);
      assert.equal((yield* request(atCursor(folderPage(root.id), contents.next))).status, 400);
      assert.deepEqual(
        yield* page(
          yield* request(`${library}/search`, searchBody({ q: "coast", kinds: ["image"] })),
        ),
        { rows: [], next: null },
      );
      assert.equal(
        (yield* request(`${library}/search`, searchBody({ kinds: ["wrong"] }))).status,
        400,
      );
    }),
  ),
);

test(
  "item manifests describe kept websites and authenticated contents support ranges and revalidation",
  run(() =>
    Effect.gen(function* () {
      const { request } = yield* setup;

      const folder = yield* newFolder("Shore guide", {
        in: { project: orchard },
        keepTogether: true,
      });

      const html = '<link rel="stylesheet" href="css/site.css"><h1>Coast guide</h1>';
      const css = "h1 { color: green }";

      const saved = yield* save(
        {
          "start #1 %.html": html,
          "index.html": "<h1>Index</h1>",
          "css/site.css": css,
          "clip.webm": "0123456789",
          "missing.pdf": "missing",
        },
        { into: { folder }, opensTo: "start #1 %.html" },
      );

      const missing = saved.files.find(({ name }) => name === "missing.pdf");
      assert(missing);
      const sql = yield* SqlClient.SqlClient;
      yield* sql`update library_versions set missing=true where item_id=${missing.id}`;
      yield* sql`insert into library_previews(version_id,media_type,data)
      select id,'image/png',${Buffer.from("small preview")} from library_versions where item_id=${folder}`;
      yield* organize({ _tag: "Pin", id: folder, pinned: true });

      const details = yield* item(yield* request(itemDetails(folder)));
      assert.match(details, {
        version: 1,
        lead: "start #1 %.html",
        entry: {
          project: orchard,
          path: ["Orchard"],
          pinned: true,
          folder: { keepTogether: true, files: 5 },
          contents: {
            kind: "website",
            size: Buffer.byteLength(html + css + "<h1>Index</h1>0123456789missing"),
            files: 5,
          },
        },
      });
      assert(details.entry.contents?.savedAt);
      const activity = yield* recent(yield* request(`${library}/recent`));
      assert.deepEqual(
        activity.rows.flatMap(({ entries }) => entries.map(({ id }) => id)),
        [folder],
      );

      const start = details.files.find(({ path }) => path === details.lead);
      const style = details.files.find(({ path }) => path === "css/site.css");
      const clip = details.files.find(({ path }) => path === "clip.webm");
      assert(start?.url && start.id && start.version && style?.url && clip?.url);
      assert.match(
        details.files.find(({ path }) => path === "missing.pdf"),
        { missing: true, url: null },
      );
      assert.equal(clip.sha256, "84d89877f0d4041efb6bf91a16f0248f2fd573e6af05c19f96bedb9f882f7882");
      assert.equal(clip.size, 10);
      assert.equal((yield* request(start.url, undefined, null)).status, 401);

      const htmlResponse = yield* request(start.url);
      assert.equal(htmlResponse.status, 200);
      assert.contains(htmlResponse.headers.get("content-security-policy") ?? "", "sandbox");
      assert.equal(htmlResponse.headers.get("x-content-type-options"), "nosniff");
      assert.equal(htmlResponse.headers.get("cross-origin-resource-policy"), "same-origin");
      assert.match(htmlResponse.headers.get("content-type") ?? "", /^text\/plain/u);
      assert.equal(yield* Effect.promise(() => htmlResponse.text()), html);
      const stylesheet = yield* request(style.url);
      assert.equal(yield* Effect.promise(() => stylesheet.text()), css);

      const etag = `"${clip.sha256}"`;
      const range = yield* request(clip.url, { headers: { range: "bytes=2-5", "if-range": etag } });
      assert.equal(range.status, 206);
      assert.equal(range.headers.get("content-range"), "bytes 2-5/10");
      assert.equal(range.headers.get("accept-ranges"), "bytes");
      assert.equal(range.headers.get("etag"), etag);
      assert(range.headers.get("fleetfrog-expires-at"));
      assert.equal(yield* Effect.promise(() => range.text()), "2345");

      const unchanged = yield* request(clip.url, { headers: { "if-none-match": etag } });
      assert.equal(unchanged.status, 304);
      assert.equal(unchanged.headers.get("etag"), etag);
      assert(unchanged.headers.get("fleetfrog-expires-at"));
      assert.equal(unchanged.body, null);
      const invalid = yield* request(clip.url, { headers: { range: "bytes=99-" } });
      assert.equal(invalid.status, 416);
      assert.equal(invalid.headers.get("content-range"), "bytes */10");

      assert(details.entry.previewUrl);
      assert.equal((yield* request(details.entry.previewUrl, undefined, null)).status, 401);
      const image = yield* request(details.entry.previewUrl);
      assert.equal(image.status, 200);
      assert.equal(image.headers.get("content-type"), "image/png");
      assert.equal(yield* Effect.promise(() => image.text()), "small preview");

      yield* save(
        { "start #1 %.html": "<h1>Latest map</h1>" },
        {
          into: { folder },
          details: { "start #1 %.html": { replaces: { id: start.id, version: start.version } } },
        },
      );
      const latest = yield* item(yield* request(itemDetails(folder)));
      assert.equal(latest.version, 2);
      assert(latest.files.some(({ url }) => url?.includes("/2/contents/")));
    }),
  ),
);

test(
  "mobile sign-in enforces account scope, removes Trash, permits archived direct reads and revokes all reads on disconnect",
  run(() =>
    Effect.gen(function* () {
      const { request, signedIn } = yield* setup;
      const folder = yield* newFolder("Reports", { in: { project: orchard } });

      const {
        files: [active, archived, trashed],
      } = yield* save(
        { "active.md": "survey", "archived.md": "survey", "trashed.md": "survey" },
        { into: { folder } },
      );

      assert(active && archived && trashed);
      const beforeArchive = yield* item(yield* request(itemDetails(archived.id)));
      const beforeTrash = yield* item(yield* request(itemDetails(trashed.id)));
      const activeItem = yield* item(yield* request(itemDetails(active.id)));
      const archivedUrl = beforeArchive.files[0]?.url;
      const trashedUrl = beforeTrash.files[0]?.url;
      const activeUrl = activeItem.files[0]?.url;
      assert(archivedUrl && trashedUrl && activeUrl);

      yield* organize({ _tag: "Archive", id: archived.id }, { _tag: "Trash", id: trashed.id });

      for (const path of [folderPage(folder), projectRecent(orchard)]) {
        assert.deepEqual(
          (yield* page(yield* request(path))).rows.map(({ id }) => id),
          [active.id],
        );
      }

      assert.deepEqual(
        (yield* page(yield* request(`${library}/search`, searchBody({ q: "survey" })))).rows.map(
          ({ id }) => id,
        ),
        [active.id],
      );
      assert((yield* item(yield* request(itemDetails(archived.id)))).entry.archived);
      const archivedContent = yield* request(archivedUrl);
      assert.equal(archivedContent.status, 200);
      assert.equal(yield* Effect.promise(() => archivedContent.text()), "survey");
      yield* assertUnavailable(yield* request(itemDetails(trashed.id)));
      assert.equal(
        (yield* request(trashedUrl, {
          headers: { "if-none-match": `"${activeItem.files[0]?.sha256}"` },
        })).status,
        404,
      );
      yield* eraseFromLibrary({ item: trashed.id, version: null });
      yield* assertUnavailable(yield* request(itemDetails(trashed.id)));
      const nonexistent = itemDetails(randomUUID());
      yield* assertUnavailable(yield* request(nonexistent));
      const signedOut = yield* request(nonexistent, undefined, null);
      assert.equal(signedOut.status, 401);
      assert.equal(yield* Effect.promise(() => signedOut.text()), "");

      const malformed = yield* request(itemDetails("not-a-uuid"));
      assert.equal(malformed.status, 404);
      assert.equal(yield* Effect.promise(() => malformed.text()), "");
      const notARoute = yield* request(`${itemDetails(active.id)}/unsupported`);
      assert.equal(notARoute.status, 404);
      assert.equal(yield* Effect.promise(() => notARoute.text()), "");

      const member = UserId.make(randomUUID());
      const sql = yield* SqlClient.SqlClient;
      yield* sql`insert into users(id,email,display_name,role,created_at)
      values (${member},'reader@example.test','Reader','user',now())`;
      const limited = yield* device(member);
      assert.deepEqual(
        yield* recent(yield* request(`${library}/recent`, undefined, limited.secret)),
        { rows: [] },
      );

      yield* assertUnavailable(yield* request(itemDetails(active.id), undefined, limited.secret));

      for (const path of [activeUrl, folderPage(folder), projectRecent(orchard)]) {
        const hidden = yield* request(path, undefined, limited.secret);
        assert.equal(hidden.status, 404);
        assert.equal(yield* Effect.promise(() => hidden.text()), "");
      }

      yield* disconnectDevice(owner, signedIn.id);
      const wrong = yield* request(`${library}/search`, searchBody({ q: "survey" }));
      assert.equal(wrong.status, 401);
      assert.equal(wrong.headers.get("fleetfrog-sign-in"), "disconnected");

      for (const path of [
        `${library}/recent`,
        itemDetails(active.id),
        activeUrl,
        folderPage(folder),
        projectRecent(orchard),
      ]) {
        const disconnected = yield* request(path, {
          headers: { "if-none-match": `"${activeItem.files[0]?.sha256}"` },
        });

        assert.equal(disconnected.status, 401);
        assert.equal(disconnected.headers.get("fleetfrog-sign-in"), "disconnected");
      }
    }),
  ),
);

test(
  "an older kept-folder address cannot serve a companion after its version goes to Trash",
  run(() =>
    Effect.gen(function* () {
      const { request } = yield* setup;
      const folder = yield* newFolder("Pond guide", { keepTogether: true });
      const into = { folder };
      const saved = yield* save({ "index.html": "<h1>Guide</h1>", "coast.css": "h1 {}" }, { into });
      const original = saved.files.find(({ name }) => name === "index.html");
      assert(original);
      yield* commentOnLibrary({ id: original.id, action: "add", text: "Change the masthead" });
      const sql = yield* SqlClient.SqlClient;
      yield* sql`insert into library_previews(version_id,media_type,data)
        select id,'image/png',${Buffer.from("first preview")} from library_versions where item_id=${folder}`;

      const first = yield* item(yield* request(itemDetails(folder)));
      const url = first.files.find(({ id }) => id === original.id)?.url;
      const companion = first.files.find(({ path }) => path === "coast.css");
      assert(url && first.entry.previewUrl && companion?.id && companion.url);
      const content = yield* request(url);
      const etag = content.headers.get("etag");
      assert.equal(yield* Effect.promise(() => content.text()), "<h1>Guide</h1>");
      assert(etag);
      yield* save(
        { "index.html": "<h1>New guide</h1>" },
        {
          into,
          details: { "index.html": { replaces: { id: original.id, version: 1 } } },
        },
      );
      yield* organize({ _tag: "Trash", id: original.id, version: 1 });

      assert.equal((yield* request(url, { headers: { "if-none-match": etag } })).status, 404);
      assert.equal((yield* request(first.entry.previewUrl)).status, 404);
      yield* organize({ _tag: "Trash", id: companion.id });
      assert.equal((yield* request(companion.url)).status, 404);
      assert.deepEqual(
        yield* page(yield* request(`${library}/search`, searchBody({ q: "masthead" }))),
        { rows: [], next: null },
      );
    }),
  ),
);

test(
  "a kept snapshot serves paths created by renaming a folder",
  run(() =>
    Effect.gen(function* () {
      const { request } = yield* setup;
      const folder = yield* newFolder("Guide", { keepTogether: true });
      const css = yield* newFolder("css", { in: { folder } });
      yield* save(
        { "index.html": "<h1>Guide</h1>", "css/style.css": "h1 {}" },
        { into: { folder } },
      );
      const label = "庭".repeat(86);
      yield* organize({ _tag: "Rename", id: css, name: label });
      const latest = yield* item(yield* request(itemDetails(folder)));
      const stylesheet = latest.files.find(({ path }) => path === `${label}/style.css`);
      assert(stylesheet?.url);
      const bytes = yield* request(stylesheet.url);
      assert.equal(bytes.status, 200);
      assert.equal(yield* Effect.promise(() => bytes.text()), "h1 {}");
    }),
  ),
);

test(
  "stored bytes must still exist for a mobile file to return conditional or range status",
  run(() =>
    Effect.gen(function* () {
      const { request } = yield* setup;
      const folder = yield* newFolder("Manuals");

      const {
        files: [saved],
      } = yield* save({ "masthead.pdf": "Some bytes" }, { into: { folder } });

      assert(saved);
      const details = yield* item(yield* request(itemDetails(saved.id)));
      const [file] = details.files;
      assert(file?.url && file.sha256);
      const reader = yield* libraryReader;

      const located = yield* findFile(
        reader,
        { item: saved.id, version: saved.version },
        file.path,
      );

      assert(located && located.copies.length > 0);
      const storage = yield* LibraryStorage;
      yield* Effect.forEach(located.copies, storage.remove);

      const missing = yield* request(file.url, {
        headers: { "if-none-match": `"${file.sha256}"` },
      });

      const beyond = yield* request(file.url, { headers: { range: "bytes=999-" } });
      const fetched = yield* request(file.url);
      const unknown = yield* request(file.url.replace("masthead.pdf", "unknown.pdf"));
      assert.equal(missing.status, 404);
      assert.equal(yield* Effect.promise(() => missing.text()), "");
      const stillListed = yield* item(yield* request(itemDetails(saved.id)));
      assert.equal(stillListed.entry.id, saved.id);
      assert.equal(stillListed.version, saved.version);
      assert.equal(beyond.status, 404);
      assert.equal(fetched.status, 404);
      assert.equal(unknown.status, 404);
      assert.equal(
        yield* Effect.promise(() => fetched.text()),
        yield* Effect.promise(() => unknown.text()),
      );
    }),
  ),
);

test(
  "common search terms page back to older matches when the newest group fills exactly one page",
  run(() =>
    Effect.gen(function* () {
      const { request } = yield* setup;
      const folder = yield* newFolder("Letters");
      yield* save({ "first.md": "A note" }, { into: { folder } });
      const sql = yield* SqlClient.SqlClient;
      yield* sql`insert into library_items(owner,parent_id,is_folder,name,name_key,changed_at)
        select ${owner},${folder},false,n||'.md',n||'.md','2026-01-01'::timestamptz+n*interval '1 second'
        from generate_series(1,3600) n`;
      yield* sql`insert into library_versions(item_id,change_id,number,kind,path,size,sha256,body)
        select i.id,(select id from library_changes limit 1),1,'document',i.name,1,'0',
          case when split_part(i.name,'.',1)::int<=600 or split_part(i.name,'.',1)::int>3550
            then 'Persimmon' else 'Plum' end
        from library_items i where i.last_version=0 and not i.is_folder`;

      const query = { q: "persimmon" };
      const first = yield* page(yield* request(`${library}/search`, searchBody(query)));
      assert.equal(first.rows.length, 50);
      assert(first.next);

      const second = yield* page(
        yield* request(`${library}/search`, searchBody({ ...query, after: first.next })),
      );

      assert.equal(second.rows[0]?.name, "600.md");
    }),
  ),
);

test(
  "mobile rows name symbols and link to pictures the signed-in account can load",
  run(() =>
    Effect.gen(function* () {
      const { request } = yield* setup;
      const plans = yield* newFolder("Plans");
      const drawings = yield* newFolder("Drawings");
      const stock = yield* newFolder("Stock");
      const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABAAg==";
      yield* organize(
        { _tag: "SetIcon", id: plans, icon: "leaf" },
        { _tag: "SetIcon", id: drawings, icon: png },
        { _tag: "SetIcon", id: stock, icon: "logo:docker" },
      );

      const { rows } = yield* page(yield* request(`${library}/folders`));
      const named = new Map(rows.map((row) => [row.name, row]));
      assert.equal(named.get("Plans")?.icon, "leaf");
      assert.equal(named.get("Plans")?.iconUrl, undefined);

      for (const name of ["Drawings", "Stock"]) {
        const address = named.get(name)?.iconUrl;
        assert(address);
        const shown = yield* request(address);
        assert.equal(shown.status, 200);
        assert.equal(shown.headers.get("content-type"), "image/png");
        assert.equal((yield* request(address, {}, null)).status, 401);
      }

      assert.equal((yield* request(`${library}/icons/image:unknown`)).status, 404);
    }),
  ),
);
