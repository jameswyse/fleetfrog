import { createHash } from "node:crypto";

import { DateTime, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { assert, test } from "ubqtest";

import { ShownFiles, shownFilesKey, ShownItem } from "@fleetfrog/protocol/library/shownItem";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { connect, reply } from "../client/testMcpClient.ts";
import { openDownload } from "./libraryDownloads.ts";
import { librarySetup } from "./testLibrary.ts";

import type { ProjectSelection } from "@fleetfrog/protocol/dashboard/clientGrants";

const decodeItem = Schema.decodeUnknownSync(ShownItem);
const decodeFiles = Schema.decodeUnknownSync(ShownFiles);

const decodeRead = Schema.decodeUnknownSync(Schema.Struct({ address: Schema.String }));

const decodeDownloads = Schema.decodeUnknownSync(
  Schema.Struct({ files: Schema.NonEmptyArray(Schema.Struct({ address: Schema.String })) }),
);

test(
  "showing an item gives the page an address for its files and the agent only its details",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, save, url } = yield* librarySetup;
      const { item } = yield* save({ "report.md": "# Lids", "photos/lid.svg": "<svg />" });
      yield* save(
        { "report.md": "# New lids" },
        { to: { _tag: "Version", item, expectedVersion: 1 } },
      );

      const { tools, call, readResource } = yield* connect(reader.env);
      const show = tools.find(({ name }) => name === "library-display");
      const helper = tools.find(({ name }) => name === "library-display-files");
      const resourceUri = "ui://fleetfrog/library-item";
      assert.deepEqual(show?._meta, { ui: { resourceUri } });
      assert.deepEqual(helper?._meta, { ui: { resourceUri, visibility: ["app"] } });

      const shown = yield* call("library-display", { item, version: 1 });

      const visible = {
        item,
        version: 1,
        title: "Lid drawing",
        kind: "document",
        link: `${url}/library/${item}/versions/1`,
      };

      assert.deepEqual(reply(shown), visible);
      assert.deepEqual(shown.structuredContent, visible);

      assert.match(reply(yield* call("library-display", { item })), {
        version: 2,
        link: `${url}/library/${item}`,
      });

      const { address, lead, files, fileCount } = decodeFiles(shown._meta?.[shownFilesKey]);
      assert.deepEqual(lead, {
        path: "report.md",
        size: 6,
        mediaType: "text/markdown",
        missing: false,
      });
      assert.equal(fileCount, 2);
      assert.deepEqual(files.map(({ path }) => path).toSorted(), ["photos/lid.svg", "report.md"]);

      const read = (from: string) =>
        Effect.promise(async () => (await fetch(`${from}/${lead.path}`)).text());

      assert.equal(yield* read(address), "# Lids");

      const again = yield* call("library-display-files", { item, version: 1 });
      const opened = decodeFiles(again.structuredContent);
      assert.deepEqual(opened.files, files);
      assert.equal(yield* read(opened.address), "# Lids");
      assert.equal(
        decodeItem((yield* call("library-display", { item })).structuredContent).version,
        2,
      );

      const {
        contents: [page],
      } = yield* readResource({ uri: resourceUri });

      assert(page && "text" in page);
      assert.equal(page.mimeType, "text/html;profile=mcp-app");
      assert.deepEqual(page._meta, {
        ui: {
          csp: { resourceDomains: [url], connectDomains: [url], frameDomains: [url] },
          prefersBorder: true,
        },
      });
      const [, policy] = /Content-Security-Policy"\s+content="([^"]+)"/u.exec(page.text) ?? [];
      const scripts = [...page.text.matchAll(/<script\b[^>]*>([^]*?)<\/script\b[^>]*>/giu)];
      assert.equal(scripts.length, 1);

      const hash = createHash("sha256")
        .update(scripts[0]?.[1] ?? "")
        .digest("base64");

      assert.equal(
        policy,
        `script-src 'sha256-${hash}' ${url}/chat/ ${url}/assets/; frame-src ${url}/library-pages/`,
      );
      assert.contains(page.text, `data-viewer="${url}/chat/viewer.js"`);
      assert.notContains(page.text, item);
    }),
  ),
);

test(
  "a client can't show an item it can't read",
  liveEffect(() =>
    Effect.gen(function* () {
      const { grant, owner, project, save } = yield* librarySetup;
      const { item } = yield* save({ "report.md": "# Lids" });

      const limited = yield* grant(owner, "read", [project]);

      const { call } = yield* connect(limited.env);

      for (const name of ["library-display", "library-display-files", "library-show"]) {
        const refused = yield* call(name, { item, version: 1 });
        assert.equal(refused.isError, true);
        assert.equal(refused._meta?.[shownFilesKey], undefined);
        assert.match(reply(refused), { reason: "LibraryItemMissing" });
      }
    }),
  ),
);

test(
  "a shown item's files stay open for a day, and other addresses for an hour",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, save, sql } = yield* librarySetup;
      const { item } = yield* save({ "manual.pdf": "%PDF-1.7" });
      const { call } = yield* connect(reader.env);
      const asked = yield* DateTime.now;

      const shown = yield* call("library-display", { item });
      const reopened = yield* call("library-display-files", { item });
      const read = yield* call("library-show", { item });
      const downloads = decodeDownloads(reply(yield* call("library-download", { item })));

      const isOpenAfter = (address: string, minutes: number) => {
        const [version, grant, expires, signature] = new URL(address).pathname.split("/").slice(3);

        return Effect.gen(function* () {
          yield* TestClock.setTime(DateTime.toEpochMillis(asked) + minutes * 60_000);
          const opened = yield* openDownload({ item, version, grant, expires, signature });

          return opened !== null;
        }).pipe(Effect.provide(TestClock.layer()), Effect.provideService(SqlClient.SqlClient, sql));
      };

      const day = 24 * 60;

      for (const [address, minutes] of [
        [decodeFiles(shown._meta?.[shownFilesKey]).address, day],
        [decodeFiles(reopened.structuredContent).address, day],
        [decodeRead(reply(read)).address, 60],
        [downloads.files[0].address, 60],
      ] as const) {
        assert.equal(yield* isOpenAfter(address, minutes - 1), true);
        assert.equal(yield* isOpenAfter(address, minutes + 1), false);
      }
    }),
  ),
);

test(
  "a shown item's files close as soon as the client or the item is taken away",
  liveEffect(() =>
    Effect.gen(function* () {
      const { grant, owner, project, dashboard, save } = yield* librarySetup;
      const to = { _tag: "New", title: "Lid drawing", project } as const;
      const { item } = yield* save({ "report.md": "# Lids" }, { to });

      const show = Effect.fnUntraced(function* (projects: ProjectSelection) {
        const { id, env } = yield* grant(owner, "read", projects);

        const { call } = yield* connect(env);
        const shown = yield* call("library-display", { item });
        const { address, lead } = decodeFiles(shown._meta?.[shownFilesKey]);

        const status = Effect.promise(async () => (await fetch(`${address}/${lead.path}`)).status);
        assert.equal(yield* status, 200);

        return { id, status };
      });

      const revoked = yield* show("all");
      const limited = yield* show([project]);
      const kept = yield* show("all");

      yield* dashboard("Revoke", { id: revoked.id, revision: 1 });
      assert.equal(yield* revoked.status, 404);

      yield* dashboard("EditLibraryItem", { item, project: null });
      assert.equal(yield* limited.status, 404);

      assert.equal(yield* kept.status, 200);
      yield* dashboard("TrashFromLibrary", { item, version: null });
      assert.equal(yield* kept.status, 404);
    }),
  ),
);

test(
  "a page on another site can read a download address and nothing else",
  liveEffect(() =>
    Effect.gen(function* () {
      const { reader, owner, save, request } = yield* librarySetup;
      const { item } = yield* save({ "lid.svg": "<svg />" });
      const { address } = yield* reader.client("DownloadFromLibrary", { item, version: 1 });

      const granted = (path: string, method = "GET") =>
        request(path, { method, headers: { origin: "null", cookie: owner } }).pipe(
          Effect.map(({ headers }) => ({
            origin: headers.get("access-control-allow-origin"),
            resource: headers.get("cross-origin-resource-policy"),
          })),
        );

      assert.deepEqual(yield* granted(`${address}/lid.svg`), {
        origin: "*",
        resource: "cross-origin",
      });

      for (const path of [
        `/library-files/${item}/1/lid.svg`,
        `/library-previews/${item}/1`,
        `/library-uploads/unknown/lid.svg`,
        "/client",
        "/mcp",
        "/auth/session",
        "/.well-known/oauth-protected-resource/mcp",
      ]) {
        for (const method of ["GET", "POST", "OPTIONS"]) {
          const { origin, resource } = yield* granted(path, method);
          assert.equal(origin, null);
          assert.notEqual(resource, "cross-origin");
        }
      }
    }),
  ),
);
