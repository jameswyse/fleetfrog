import { Effect, Schema } from "effect";
import { assert, test } from "ubqtest";

import { ShownFiles, shownFilesKey, ShownItem } from "@fleetfrog/protocol/library/shownItem";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { connect, reply } from "../client/testMcpClient.ts";
import { librarySetup } from "./testLibrary.ts";

const decodeItem = Schema.decodeUnknownSync(ShownItem);
const decodeFiles = Schema.decodeUnknownSync(ShownFiles);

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
      const show = tools.find(({ name }) => name === "library-show");
      const helper = tools.find(({ name }) => name === "library-show-files");
      const resourceUri = "ui://fleetfrog/library-item";
      assert.deepEqual(show?._meta, { ui: { resourceUri } });
      assert.deepEqual(helper?._meta, { ui: { resourceUri, visibility: ["app"] } });

      const shown = yield* call("library-show", { item, version: 1 });

      const visible = {
        item,
        version: 1,
        title: "Lid drawing",
        kind: "document",
        link: `${url}/library/${item}/versions/1`,
      };

      assert.deepEqual(reply(shown), visible);
      assert.deepEqual(shown.structuredContent, visible);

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

      const again = yield* call("library-show-files", { item, version: 1 });
      const opened = decodeFiles(again.structuredContent);
      assert.deepEqual(opened.files, files);
      assert.equal(yield* read(opened.address), "# Lids");
      assert.equal(
        decodeItem((yield* call("library-show", { item })).structuredContent).version,
        2,
      );

      const {
        contents: [page],
      } = yield* readResource({ uri: resourceUri });

      assert(page && "text" in page);
      assert.equal(page.mimeType, "text/html;profile=mcp-app");
      assert.deepEqual(page._meta, {
        ui: { csp: { resourceDomains: [url], connectDomains: [url] }, prefersBorder: true },
      });
      assert.contains(page.text, `script-src ${url}/chat/ ${url}/assets/"`);
      assert.contains(page.text, `src="${url}/chat/viewer.js"`);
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

      const limited = yield* grant(owner, {
        _tag: "IssueReader",
        id: crypto.randomUUID(),
        label: "Selected",
        projects: [project],
      });

      const { call } = yield* connect(limited.env);

      for (const name of ["library-show", "library-show-files"]) {
        const refused = yield* call(name, { item, version: 1 });
        assert.equal(refused.isError, true);
        assert.equal(refused._meta?.[shownFilesKey], undefined);
        assert.match(reply(refused), { reason: "LibraryItemMissing" });
      }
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
