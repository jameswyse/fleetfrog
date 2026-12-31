import { createHash } from "node:crypto";
import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { Effect, FileSystem, Schema } from "effect";
import { McpSchema } from "effect/ai";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { assert, test } from "ubqtest";

import { installation } from "@fleetfrog/hub/testInstallation";
import { makeClient } from "@fleetfrog/protocol/dashboard/clientApi";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { cliPath, cliProcess, connect, connectToHub, laterHub } from "./testCli.ts";

const cachedTool = (name: string) => new McpSchema.Tool({ name, inputSchema: { type: "object" } });

const png = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3);

const decodeSaved = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      receipt: Schema.Struct({
        item: Schema.String,
        save: Schema.String,
        status: Schema.Literal("SavedToLibrary"),
      }),
      version: Schema.Int,
      link: Schema.String,
    }),
  ),
);

const decodeMatches = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      items: Schema.Array(
        Schema.Struct({
          item: Schema.String,
          match: Schema.optionalKey(
            Schema.Struct({
              version: Schema.Int,
              path: Schema.String,
              line: Schema.NullOr(Schema.String),
            }),
          ),
        }),
      ),
      before: Schema.NullOr(Schema.String),
    }),
  ),
);

const decodeRead = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      file: Schema.Struct({ path: Schema.String, size: Schema.Int }),
      files: Schema.Array(Schema.Struct({ path: Schema.String })),
      content: Schema.Null,
      address: Schema.optionalKey(Schema.String),
      reason: Schema.optionalKey(Schema.String),
    }),
  ),
);

const decodeListed = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      link: Schema.String,
      fileCount: Schema.Int,
      files: Schema.Array(Schema.Unknown),
      content: Schema.optionalKey(Schema.Struct({ text: Schema.String })),
    }),
  ),
);

const Address = Schema.Struct({ path: Schema.String, address: Schema.String });

const decodeUploads = Schema.decodeUnknownEffect(
  Schema.Struct({
    receipt: Schema.Struct({ item: Schema.String }),
    uploads: Schema.Tuple([Address]),
  }),
);

const decodeDownloads = Schema.decodeUnknownEffect(
  Schema.Struct({ files: Schema.Tuple([Address]) }),
);

const decodeLink = Schema.decodeUnknownEffect(Schema.Struct({ link: Schema.String }));

const clients = Effect.gen(function* () {
  const { signIn, grant, libraryDirectory, sql, url } = yield* installation;
  const cookie = yield* signIn("owner");
  const dashboard = makeClient({ url, headers: { cookie } });
  const { env, client } = yield* grant(cookie, "edit");
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const fs = yield* FileSystem.FileSystem;
  const folder = yield* fs.makeTempDirectoryScoped();

  const cli = (...args: string[]) => spawner.string(cliProcess(args, { env }));

  const refusal = (...args: string[]) =>
    spawner.string(
      cliProcess(args, {
        env,
        stderr: "pipe",
        stdout: "ignore",
      }),
      { includeStderr: true },
    );

  return { env, client, cli, refusal, fs, folder, libraryDirectory, sql, dashboard };
});

const lidFolder = Effect.gen(function* () {
  const opened = yield* clients;
  const { fs, folder, cli } = opened;
  const lid = path.join(folder, "lid");
  yield* fs.makeDirectory(path.join(lid, "photos"), { recursive: true });
  yield* fs.writeFile(path.join(lid, "photos", "top #1.png"), png);
  yield* fs.writeFileString(path.join(lid, "notes.md"), "Print the heron lid slowly.");
  const elsewhere = path.join(folder, "elsewhere");
  yield* fs.makeDirectory(elsewhere);

  const save = ["library", "save", lid, "--title", "Heron lid", "--save", crypto.randomUUID()];

  return { ...opened, lid, elsewhere, save, saved: cli(...save).pipe(Effect.flatMap(decodeSaved)) };
});

test(
  "a Library save finishes when the reader closes after the first progress line",
  liveEffect(() =>
    Effect.gen(function* () {
      const { env, cli, save } = yield* lidFolder;

      const saving = yield* ChildProcess.make(
        "bash",
        ["-o", "pipefail", "-c", '"$@" 2>&1 | head -n 1', "bash", cliPath, ...save],
        { env },
      );

      assert.equal<number>(yield* saving.exitCode, 0);
      assert.contains(yield* cli("library", "show", "Heron lid"), "Print the heron lid slowly.");
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "the CLI saves a folder without its hidden files or links, and finds it by its text",
  liveEffect(() =>
    Effect.gen(function* () {
      const { client, cli, fs, lid, elsewhere, save } = yield* lidFolder;
      yield* fs.writeFileString(path.join(lid, ".env"), "TOKEN=private");
      const cache = path.join(lid, ".cache");
      yield* fs.makeDirectory(cache, { mode: 0o000 });
      yield* fs.writeFileString(path.join(elsewhere, "key"), "private");
      yield* fs.symlink(elsewhere, path.join(lid, "linked"));

      const saved = yield* cli(...save).pipe(Effect.ensuring(Effect.orDie(fs.chmod(cache, 0o700))));
      const { receipt, version, link } = yield* decodeSaved(saved);
      const { item } = receipt;
      assert.equal(version, 1);
      assert(link.endsWith(`/library/${item}`));

      for (const name of [".env", ".cache", "linked"]) {
        assert.contains(saved, path.join(lid, name));
      }

      assert.deepEqual(
        (yield* client("LibraryItem", { item })).shown.files.map((file) => file.path),
        ["notes.md", "photos/top #1.png"],
      );

      const [repeated, found, read] = yield* Effect.all(
        [cli(...save), cli("library", "search", "heron lid slowly"), cli("library", "show", item)],
        { concurrency: 3 },
      );

      assert.deepEqual((yield* decodeSaved(repeated)).receipt, receipt);
      assert.contains(found, item);
      assert.contains(read, "Print the heron lid slowly.");
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "the Library Trash keeps whole items and single versions separate across the CLI and MCP",
  liveEffect(() =>
    Effect.gen(function* () {
      const { env, cli, refusal, saved, lid } = yield* lidFolder;
      const { item, save } = (yield* saved).receipt;
      const mcp = yield* connect(env);
      const tools = yield* mcp.listTools();

      const call = (name: string, args: Schema.JsonObject) => {
        const tool = tools.find((candidate) => candidate.name === name) ?? cachedTool(name);

        return mcp.callTool({ tool, arguments: args });
      };

      assert.match(tools.find((tool) => tool.name === "library-organize")?.annotations, {
        destructiveHint: true,
        readOnlyHint: false,
      });
      assert.contains(yield* refusal("library", "trash", item, "--version", "1"), "only version");
      yield* cli("library", "save", lid, "--item", item, "--expected-version", "1");
      assert.match((yield* call("library-trash", { item, version: 1 })).structuredContent, {
        item,
        version: 1,
        status: "Trashed",
      });
      assert.match(JSON.parse(yield* cli("library", "trashed")), { items: [{ item, version: 1 }] });
      const restored = yield* cli("library", "restore", "Heron lid", "--version", "1");
      assert.contains(restored, `/library/${item}/versions/1`);
      yield* cli("library", "trash", "Heron lid");
      assert.match((yield* call("library-trashed", {})).structuredContent, {
        items: [{ item, version: null, versions: 2 }],
      });
      assert.equal((yield* call("library-restore", { item, version: 1 })).isError, true);
      assert.match(JSON.parse(yield* cli("library", "restore", "Heron lid", "--trash")), {
        status: "OutOfTrash",
      });
      assert.match((yield* call("library-trashed", {})).structuredContent, { items: [] });
      assert.match(JSON.parse(yield* cli("library", "storage", "--missing")), {
        storageAllowanceBytes: null,
        missing: [],
      });
      assert.match((yield* call("library-storage", {})).structuredContent, {
        storageAllowanceBytes: null,
      });
      assert.contains(yield* refusal("library", "cancel"), "save");
      yield* cli("library", "cancel", save);
      assert.contains(yield* cli("library", "show", item, "--version", "1"), "heron lid");
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "the CLI says which item and version a file on disk is, after a newer version replaced it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { cli, refusal, fs, lid, folder, saved } = yield* lidFolder;
      const { item } = (yield* saved).receipt;
      const kept = path.join(folder, "renamed.md");
      yield* fs.copyFile(path.join(lid, "notes.md"), kept);
      yield* fs.writeFileString(path.join(lid, "notes.md"), "Print the heron lid quickly.");
      yield* cli("library", "save", lid, "--item", item, "--expected-version", "1");

      const find = (file: string) =>
        cli("library", "search", "--file", file).pipe(Effect.flatMap(decodeMatches));

      assert.deepEqual(
        yield* cli("library", "list", "--file", kept).pipe(Effect.flatMap(decodeMatches)),
        yield* find(kept),
      );
      assert.contains(yield* refusal("library", "save", lid, "--item", item), "--expected-version");

      const [old, unknown, absent] = yield* Effect.all(
        [
          find(kept),
          find(cliPath),
          refusal("library", "search", "--file", path.join(folder, "gone.md")),
        ],
        { concurrency: 3 },
      );

      assert.deepEqual(old.items, [{ item, match: { version: 1, path: "notes.md", line: null } }]);
      assert.deepEqual(unknown.items, []);
      assert.contains(absent, "gone.md");
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "an agent's search puts the best match first, says which line matched and pages in that order",
  liveEffect(() =>
    Effect.gen(function* () {
      const { cli, fs, folder } = yield* clients;

      const save = Effect.fnUntraced(function* (title: string, content: string) {
        const file = path.join(folder, "notes.md");
        yield* fs.writeFileString(file, content);

        return (yield* decodeSaved(yield* cli("library", "save", file, "--title", title))).receipt
          .item;
      });

      const titled = yield* save("Heron pond liner", "Cut it to size.");
      const mentioned = yield* save("Shopping", "Seeds\nA liner for the pond\nGravel");

      const search = (...more: ReadonlyArray<string>) =>
        cli("library", "search", "--text", "pond liner", "--limit", "1", ...more).pipe(
          Effect.flatMap(decodeMatches),
        );

      const first = yield* search();
      assert.match(first, { items: [{ item: titled }] });
      assert(first.before);
      const second = yield* search("--before", first.before);

      assert.deepEqual(second, {
        items: [
          {
            item: mentioned,
            match: { version: 1, path: "notes.md", line: "A liner for the pond" },
          },
        ],
        before: null,
      });
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "an agent sees a project's folders and pins, and files items in them",
  liveEffect(() =>
    Effect.gen(function* () {
      const { cli, refusal, fs, folder, env } = yield* clients;
      const file = path.join(folder, "notes.md");
      yield* fs.writeFileString(file, "Water the beds.");

      const { projectId } = yield* Schema.decodeEffect(
        Schema.fromJsonString(Schema.Struct({ projectId: Schema.String })),
      )(yield* cli("projects", "create", "Orchard"));

      const save = (title: string, ...more: ReadonlyArray<string>) =>
        cli("library", "save", file, "--title", title, "--project", projectId, ...more);

      const plan = (yield* decodeSaved(yield* save("Bed plan", "--folder", "Drawings"))).receipt
        .item;

      const answer = yield* save("Bed report");
      const report = (yield* decodeSaved(answer)).receipt.item;
      assert.match(JSON.parse(answer), { folders: { names: ["Drawings"] } });

      const mcp = yield* connect(env);
      const tools = yield* mcp.listTools();
      assert(!tools.some(({ name }) => name === "library-edit"));
      const edit = cachedTool("library-edit");

      const moved = yield* mcp.callTool({
        tool: edit,
        arguments: { item: report, folder: "drawings", pinned: true },
      });

      assert.match(moved.structuredContent, { title: "Bed report.md", folder: "Drawings" });

      assert.match(JSON.parse(yield* cli("projects", "show", projectId)), {
        libraryItems: 2,
        libraryFolders: ["Drawings"],
        pinnedItems: [{ item: report, title: "Bed report.md" }],
      });

      const rename = [
        "library",
        "edit",
        "--project",
        projectId,
        "--folder",
        "Drawings",
        "--rename-folder",
        "Plans",
      ];

      assert.contains(yield* refusal(...rename, "--pinned"), "only project");
      assert.contains(yield* refusal(...rename.slice(0, -1), "Drawings"), "different folder name");
      assert.match(JSON.parse(yield* cli(...rename)), {
        project: projectId,
        previousFolder: "Drawings",
        folder: "Plans",
      });
      assert.match(JSON.parse(yield* cli("library", "search", "--project", projectId)), {
        items: [
          { item: report, folder: "Plans", pinned: true },
          { item: plan, folder: "Plans" },
        ],
      });

      const renamed = yield* mcp.callTool({
        tool: edit,
        arguments: { project: projectId, folder: "Plans", renameFolder: "Drawings" },
      });

      assert.match(renamed.structuredContent, {
        project: projectId,
        previousFolder: "Plans",
        folder: "Drawings",
      });
      yield* cli("library", "edit", plan, "--folder", "");
      assert.match(JSON.parse(yield* cli("library", "search", "--project", projectId)), {
        items: [{ item: report, folder: "Drawings", pinned: true }, { item: plan }],
      });
      assert.match(
        JSON.parse(yield* cli("library", "search", "--project", projectId, "--folder", "Drawings")),
        { items: [{ item: report }] },
      );
      assert.match(JSON.parse(yield* cli("library", "edit", report, "--project", "")), {
        project: null,
        folder: null,
      });
      assert.match(
        yield* refusal("library", "edit", report, "--folder", "Drawings"),
        /Folders belong to a project/u,
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "the CLI adds a version, and refuses one based on an older version",
  liveEffect(() =>
    Effect.gen(function* () {
      const { cli, refusal, lid, saved } = yield* lidFolder;
      const { item } = (yield* saved).receipt;
      const notes = path.join(lid, "notes.md");
      const change = ["library", "save", notes, "--item", item, "--expected-version", "1"];
      assert.equal((yield* decodeSaved(yield* cli(...change))).version, 2);
      const stale = yield* refusal(...change);
      assert.contains(stale, "LibraryVersionOutOfDate");
      assert.contains(stale, '"latest":2');
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "the CLI downloads the same files, and only the missing ones the next time",
  liveEffect(() =>
    Effect.gen(function* () {
      const { cli, fs, folder, saved } = yield* lidFolder;
      const { item } = (yield* saved).receipt;
      const copy = path.join(folder, "copy");
      const download = cli("library", "download", item, copy);
      yield* download;
      const copied = yield* fs.readFile(path.join(copy, "photos", "top #1.png"));
      assert.deepEqual(new Uint8Array(copied), png);
      yield* fs.remove(path.join(copy, "notes.md"));
      yield* download;
      assert.deepEqual((yield* fs.readDirectory(copy)).toSorted(), ["notes.md", "photos"]);
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "a CLI download never replaces a file, or follows a link out of its folder",
  liveEffect(() =>
    Effect.gen(function* () {
      const { refusal, fs, folder, elsewhere, saved } = yield* lidFolder;
      const { item } = (yield* saved).receipt;
      const changed = path.join(folder, "changed");
      const dangling = path.join(folder, "dangling");
      const linked = path.join(folder, "linked");
      const absent = path.join(folder, "absent");
      yield* Effect.forEach([changed, dangling, linked], (copy) => fs.makeDirectory(copy));
      yield* fs.writeFileString(path.join(changed, "notes.md"), "Print it at 0.2 mm.");
      yield* fs.symlink(absent, path.join(dangling, "notes.md"));
      yield* fs.symlink(elsewhere, path.join(linked, "photos"));

      const refusals = yield* Effect.forEach(
        [changed, dangling, linked],
        (copy) => refusal("library", "download", item, copy),
        { concurrency: 3 },
      );

      assert.contains(refusals[0], "already exists");
      assert.deepEqual(yield* fs.readDirectory(changed), ["notes.md"]);
      assert.contains(refusals[1], "already exists");
      assert.equal(yield* fs.readLink(path.join(dangling, "notes.md")), absent);
      assert.contains(refusals[2], "link");
      assert.deepEqual(yield* fs.readDirectory(elsewhere), []);
      assert.deepEqual(yield* fs.readDirectory(linked), ["photos"]);
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "a download refuses an item that would leave a Git folder behind",
  liveEffect(() =>
    Effect.gen(function* () {
      const { refusal, fs, folder, saved, sql, env } = yield* lidFolder;
      const { item } = (yield* saved).receipt;
      const copy = path.join(folder, "copy");
      yield* sql`update library_folder_files set path='.git/config' where path='notes.md'`;

      assert.contains(yield* refusal("library", "download", item, copy), ".git folder");
      assert.equal(yield* fs.exists(copy), false);

      const mcp = yield* connect(env);
      const tool = (yield* mcp.listTools()).find(({ name }) => name === "library-download");
      assert(tool);
      const answer = yield* mcp.callTool({ tool, arguments: { item } });
      assert.contains(JSON.stringify(answer), "LocalGitFolderRefused");
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "reading a model gives an address for it, and still lists the files when the hub has lost it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { cli, fs, folder, libraryDirectory } = yield* clients;
      const model = path.join(folder, "model");
      yield* fs.makeDirectory(model);
      yield* fs.writeFile(path.join(model, "lid.stl"), Uint8Array.of(0, 1, 2));
      yield* fs.writeFile(path.join(model, "base.stl"), Uint8Array.of(0, 3));

      const saved = yield* cli("library", "save", model, "--title", "Heron case");
      const { item } = (yield* decodeSaved(saved)).receipt;
      const read = cli("library", "show", item).pipe(Effect.flatMap(decodeRead));
      const { file, address = "" } = yield* read;
      const response = yield* Effect.promise((signal) => fetch(address, { signal }));
      const bytes = new Uint8Array(yield* Effect.promise(() => response.arrayBuffer()));
      assert.equal(bytes.byteLength, file.size);
      assert.equal(address.split("/").at(-1), file.path);

      yield* fs.remove(path.join(libraryDirectory, "items", item), { recursive: true });
      const lost = yield* read;
      assert.equal(lost.reason, "LibraryFileMissing");
      assert.equal(lost.files.length, 2);
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "reading a large folder lists its first files, and all of them when only its details are asked for",
  liveEffect(() =>
    Effect.gen(function* () {
      const { cli, refusal, fs, folder } = yield* clients;
      const gallery = path.join(folder, "gallery");
      yield* fs.makeDirectory(gallery);

      yield* Effect.forEach(
        Array.from({ length: 21 }, (_, index) => `${index}.md`),
        (name) => fs.writeFileString(path.join(gallery, name), "Pears."),
      );

      const saved = yield* cli("library", "save", gallery, "--title", "Orchard notes");
      const { item } = (yield* decodeSaved(saved)).receipt;
      const read = yield* decodeListed(yield* cli("library", "show", item));
      assert.match(read, { fileCount: 21, content: { text: "Pears." } });
      assert.equal(read.files.length, 20);

      const details = yield* cli("library", "show", item, "--only", "details").pipe(
        Effect.flatMap(decodeListed),
      );

      assert.equal(details.files.length, 21);
      assert.equal(details.content, undefined);
      assert(details.link.endsWith(`/library/${item}`));

      assert.contains(
        yield* refusal("library", "show", item, "--only", "details", "--path", "0.md"),
        "path and offset for contents",
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "MCP saves and downloads through one-time addresses, and shows an image as an image",
  liveEffect(() =>
    Effect.gen(function* () {
      const { env, client } = yield* clients;
      const projectId = crypto.randomUUID();
      yield* client("Create", { projectId, commandId: crypto.randomUUID(), name: "Orchard" });
      const remote = "https://example.test/orchard.git";
      yield* client("Link", {
        projectId,
        commandId: crypto.randomUUID(),
        linkId: crypto.randomUUID(),
        key: "remote:example.test/orchard",
        purpose: "",
      });

      const input = {
        title: "Lid from above",
        project: projectId,
        files: [
          {
            path: "photos/top #1.png",
            size: png.byteLength,
            sha256: createHash("sha256").update(png).digest("hex"),
          },
        ],
      };

      for (const [connection, title] of [
        [connect(env), "Lid from above.png"],
        [connectToHub(env), "Lid from above 2.png"],
      ] as const) {
        const mcp = yield* connection;
        const tools = yield* mcp.listTools();

        const call = (name: string, args: Schema.JsonObject) => {
          const tool = tools.find((candidate) => candidate.name === name) ?? cachedTool(name);

          return mcp.callTool({ tool, arguments: args });
        };

        const save = crypto.randomUUID();
        const pending = yield* call("library-save", { ...input, save });
        const cancelled = yield* decodeUploads(pending.structuredContent);
        assert.match((yield* call("library-cancel", { save })).structuredContent, { save });

        const closed = yield* Effect.promise((signal) =>
          fetch(cancelled.uploads[0].address, { method: "PUT", body: png, signal }),
        );

        assert(!closed.ok);

        const started = yield* call("library-save", { ...input, save: crypto.randomUUID() });
        const { receipt, uploads } = yield* decodeUploads(started.structuredContent);

        const reply = yield* Effect.promise((signal) =>
          fetch(uploads[0].address, { method: "PUT", body: png, signal }),
        );

        assert.match(yield* Effect.promise(() => reply.json()), { _tag: "Saved", version: 1 });

        const read = yield* call("library-show", { item: receipt.item });
        assert.match(read.structuredContent, {
          title,
          projectName: "Orchard",
          version: 1,
          latestVersion: 1,
          content: { image: "image/png" },
        });
        const image = read.content.find((part) => part.type === "image");
        assert.deepEqual(image?.data, png);

        const { link } = yield* decodeLink(read.structuredContent);
        assert(link.endsWith(`/library/${receipt.item}`));

        const pinned = yield* call("library-show", { item: receipt.item, version: 1 });
        assert.match(pinned.structuredContent, { link: `${link}/versions/1` });

        const { path: imagePath } = yield* Schema.decodeUnknownEffect(
          Schema.Struct({ file: Schema.Struct({ path: Schema.String }) }),
        )(read.structuredContent).pipe(Effect.map(({ file }) => file));

        const named = yield* call("library-show", { item: receipt.item, path: imagePath });
        assert.match(named.structuredContent, { link });

        const downloads = yield* call("library-download", { item: receipt.item });
        const { files } = yield* decodeDownloads(downloads.structuredContent);
        const downloaded = yield* Effect.promise((signal) => fetch(files[0].address, { signal }));
        assert.deepEqual(
          new Uint8Array(yield* Effect.promise(() => downloaded.arrayBuffer())),
          png,
        );
      }

      const mcp = yield* connect(env);
      const locate = (yield* mcp.listTools()).find(({ name }) => name === "projects-find");
      assert(locate);
      assert.match(
        (yield* mcp.callTool({ tool: locate, arguments: { remote } })).structuredContent,
        {
          matches: [{ projectId, libraryItems: 2 }],
        },
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "an agent told about a similar item archives it, and whoever opens the old one is sent to the new one",
  liveEffect(() =>
    Effect.gen(function* () {
      const { env, client, cli, refusal, fs, folder } = yield* clients;
      const projectId = crypto.randomUUID();
      yield* client("Create", { projectId, commandId: crypto.randomUUID(), name: "Orchard" });

      const save = Effect.fnUntraced(function* (title: string, content: string) {
        const file = path.join(folder, "plan.md");
        yield* fs.writeFileString(file, content);

        return yield* cli("library", "save", file, "--title", title, "--project", projectId);
      });

      const old = (yield* decodeSaved(yield* save("Watering plan", "Water every day."))).receipt;
      const answer = yield* save("Watering plan for summer", "Water twice a day.");
      const current = (yield* decodeSaved(answer)).receipt;

      assert.match(JSON.parse(answer), {
        similar: { items: [{ item: old.item, title: "Watering plan.md" }] },
      });

      const mcp = yield* connect(env);
      const tools = yield* mcp.listTools();

      const call = (name: string, args: Schema.JsonObject) => {
        const tool = tools.find((candidate) => candidate.name === name) ?? cachedTool(name);

        return mcp.callTool({ tool, arguments: args });
      };

      for (const name of ["library-archive", "library-restore"]) {
        assert(!tools.some((tool) => tool.name === name));
      }

      yield* call("library-archive", {
        item: old.item,
        reason: "Summer needs more water.",
        replacement: current.item,
      });

      const standing = {
        archived: { reason: "Summer needs more water.", replacement: { item: current.item } },
      };

      const [search, archivedOnly, read, downloads] = yield* Effect.all(
        [
          call("library-search", { text: "every day" }),
          call("library-search", { text: "every day", archived: true }),
          call("library-show", { item: old.item }),
          call("library-download", { item: old.item }),
        ],
        { concurrency: 4 },
      );

      assert.match(search.structuredContent, { items: [], archivedMatches: 1 });
      assert.match(archivedOnly.structuredContent, { items: [{ item: old.item, ...standing }] });
      assert.match(read.structuredContent, { ...standing, content: { text: "Water every day." } });
      assert.match(downloads.structuredContent, standing);

      const keys = Object.keys(read.structuredContent ?? {});
      assert(keys.indexOf("archived") < keys.indexOf("content"));

      const file = path.join(folder, "plan.md");
      assert.contains(
        yield* refusal("library", "save", file, "--item", old.item, "--expected-version", "1"),
        "archived",
      );

      yield* cli("library", "restore", old.item);
      const restored = yield* call("library-search", { text: "every day" });
      assert.match(restored.structuredContent, { items: [{ item: old.item }] });
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "Library search keeps unfamiliar item kinds and the agent that saved them",
  liveEffect(() =>
    Effect.gen(function* () {
      const source = {
        session: crypto.randomUUID(),
        title: null,
        tool: "future-agent",
        machine: "orchard",
        from: 1,
      };

      const item = {
        item: crypto.randomUUID(),
        title: "Orchard",
        project: null,
        version: 1,
        kind: "map",
        savedAt: "2026-06-03T10:00:00.000Z",
        savedBy: null,
        source,
        size: 1,
        files: 1,
        filesMissing: false,
        lead: { path: "map.txt", size: 1, mediaType: "text/plain" },
        excerpt: null,
        preview: false,
      };

      const env = yield* laterHub({ "library-search": { items: [item], before: null } });
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

      const output = yield* spawner.string(
        cliProcess(["library", "search", "Orchard"], {
          env,
        }),
      );

      assert.match(JSON.parse(output), { items: [{ kind: item.kind, source }] });
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "the CLI can set and read a page value without adding a version",
  liveEffect(() =>
    Effect.gen(function* () {
      const { cli, folder, fs } = yield* clients;
      const file = path.join(folder, "index.html");
      yield* fs.writeFileString(file, "<h1>Checklist</h1>");

      const {
        receipt: { item },
      } = yield* decodeSaved(yield* cli("library", "save", file, "--title", "Checklist"));

      yield* cli("library", "edit", item, "--page-key", "done", "--page-value", "yes");
      assert.match(JSON.parse(yield* cli("library", "show", item)), {
        version: 1,
        pageStorage: [["done", "yes"]],
      });
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

const savedEntry = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      id: Schema.String,
      version: Schema.Int,
      receipt: Schema.Struct({ status: Schema.Literal("SavedToLibrary"), save: Schema.String }),
      files: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
    }),
  ),
);

test(
  "the listed Library tools reject mixed calls and help an agent choose a destination or update an existing file",
  liveEffect(() =>
    Effect.gen(function* () {
      const { env, cli, fs, folder, refusal } = yield* clients;

      const { projectId } = yield* Schema.decodeEffect(
        Schema.fromJsonString(Schema.Struct({ projectId: Schema.String })),
      )(yield* cli("projects", "create", "Heron"));

      const mcp = yield* connectToHub(env);
      const tools = yield* mcp.listTools();
      assert.deepEqual(
        tools
          .filter(
            (tool) => tool.name.startsWith("library-") && tool.name !== "library-display-files",
          )
          .map((tool) => tool.name)
          .toSorted(),
        [
          "library-comment",
          "library-display",
          "library-download",
          "library-organize",
          "library-save",
          "library-search",
          "library-show",
          "library-storage",
        ],
      );

      const call = (name: string, args: Schema.JsonObject) =>
        mcp.callTool({ tool: cachedTool(name), arguments: args });

      const file = {
        path: "Report.md",
        size: 4,
        sha256: createHash("sha256").update("Bird").digest("hex"),
      };

      const request = { save: crypto.randomUUID(), note: "First count", files: [file] };

      for (const [name, input] of [
        ["library-save", { ...request, title: "Report", project: projectId }],
        ["library-show", { id: projectId, item: projectId }],
        ["library-download", { id: projectId, item: projectId }],
        ["library-display", { id: projectId, item: projectId }],
        ["library-search", { text: "Bird", query: "Bird" }],
        ["library-save", { save: request.save, project: projectId, files: [file] }],
        [
          "library-organize",
          {
            change: crypto.randomUUID(),
            steps: [{ action: "trash", id: projectId, name: "Ignore" }],
          },
        ],
      ] as const) {
        const error = yield* call(name, input);
        assert(error.isError);
        assert.contains(JSON.stringify(error.content), "Invalid");
      }

      const missing = yield* call("library-save", request);
      assert(missing.isError);
      assert.contains(JSON.stringify(missing.content), "NeedsPlace");
      assert.contains(JSON.stringify(missing.content), projectId);
      const report = path.join(folder, file.path);
      yield* fs.writeFileString(report, "Bird");

      const save = [
        "library",
        "save",
        report,
        "--project",
        "Heron",
        "--note",
        "First count",
        "--description",
        "Weekly count",
      ];

      const saved = yield* savedEntry(yield* cli(...save));
      const { id } = saved;
      assert.equal(saved.version, 1);
      const taken = yield* refusal(...save);
      assert.contains(taken, "NameTaken");
      assert.contains(taken, id);
      assert.contains(taken, "Weekly count");
      yield* fs.writeFileString(report, "Two birds");

      const update = [
        "library",
        "save",
        report,
        "--id",
        id,
        "--version",
        "1",
        "--note",
        "Counted again",
      ];

      assert.match(yield* savedEntry(yield* cli(...update)), { id, version: 2 });
      assert.contains(yield* refusal(...update), "OutOfDate");
      assert.contains(yield* cli("library", "show", id, "--version", "1"), "Bird");
      assert.contains(yield* cli("library", id, "--version", "1"), "Bird");
      assert.contains(yield* cli("library", "Report.md"), "Two birds");
      assert.contains(yield* cli("library", "show", id, "--only", "history"), "Counted again");
      assert.contains(yield* cli("library", "display", id), `/library/${id}`);
      const copy = path.join(folder, "copy");
      yield* cli("library", "download", "--item", id, copy);
      assert.equal(yield* fs.readFileString(path.join(copy, "Report.md")), "Two birds");
      assert.contains(
        yield* refusal("library", "search", "--query", "Bird", "--folder", "Notes"),
        "Invalid",
      );

      const added = yield* Schema.decodeEffect(
        Schema.fromJsonString(Schema.Struct({ comment: Schema.String })),
      )(yield* cli("library", "comment", id, "add", "--text", "Check Tuesday", "--version", "1"));

      assert.contains(yield* cli("library", "show", id, "--only", "comments"), "Check Tuesday");
      yield* cli("library", "comment", id, "resolve", "--comment", added.comment);
      assert.contains(yield* cli("library", "show", id, "--only", "comments"), "resolvedAt");
      assert.match(JSON.parse(yield* cli("library", "search", "Tuesday")), { items: [{ id }] });

      const other = path.join(folder, "Nests.md");
      yield* fs.writeFileString(other, "Two nests");
      yield* cli("library", "save", other, "--project", projectId, "--note", "Count nests");
      const search = ["library", "search", "--project", projectId, "--limit", "1"];

      const first = yield* Schema.decodeEffect(
        Schema.fromJsonString(Schema.Struct({ next: Schema.String })),
      )(yield* cli(...search));

      assert.match(JSON.parse(yield* cli(...search, "--after", first.next)), {
        items: [{ id }],
      });
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "a website keeps omitted paths, checks its starting version and removes only named files",
  liveEffect(() =>
    Effect.gen(function* () {
      const { cli, folder, fs, refusal } = yield* clients;
      const site = path.join(folder, "website");
      yield* fs.makeDirectory(site);
      yield* fs.writeFileString(path.join(site, "style.css"), "h1 { color: green }");
      const index = path.join(site, "index.html");
      yield* fs.writeFileString(index, "<h1>Garden</h1>");
      const save = ["library", "save", site, "--create", "Planting", "--note", "Publish site"];
      assert.contains(yield* refusal(...save), "NeedsAgreement");
      const { id, files } = yield* savedEntry(yield* cli(...save, "--agreed"));
      const css = files.find((file) => file.name === "style.css");
      assert(css);
      const show = () => cli("library", "show", id, "--only", "details");
      assert.match(JSON.parse(yield* show()), {
        version: 1,
        folder: { keepTogether: true },
        fileCount: 2,
      });
      yield* fs.writeFileString(index, "<h1>Orchard</h1>");

      const update = [
        "library",
        "save",
        index,
        "--path",
        "index.html",
        "--in",
        id,
        "--note",
        "New heading",
        "--version",
      ];

      yield* cli(...update, "1");
      assert.match(JSON.parse(yield* show()), { version: 2, fileCount: 2 });
      assert.contains(yield* refusal(...update, "1"), "OutOfDate");
      yield* fs.writeFileString(index, "<h1>Orchard beds</h1>");
      yield* cli(...update, "2", "--remove", css.id);
      assert.match(JSON.parse(yield* show()), { version: 3, fileCount: 1 });
      assert.contains(yield* cli("library", "search", "--scope", "trash"), css.id);
      assert.contains(
        yield* cli("library", "show", id, "--version", "1", "--path", "style.css"),
        "color: green",
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "a website update maps one file or directory to its explicit destination",
  liveEffect(() =>
    Effect.gen(function* () {
      const { cli, folder, fs, refusal } = yield* clients;
      const site = path.join(folder, "site");
      const page = path.join(site, "pages", "index.html");
      yield* fs.makeDirectory(path.dirname(page), { recursive: true });
      yield* fs.writeFileString(path.join(site, "index.html"), "Home");
      yield* fs.writeFileString(page, "Beds");

      const { id } = yield* savedEntry(
        yield* cli("library", "save", site, "--create", "Tour", "--agreed", "--note", "Publish"),
      );

      yield* fs.writeFileString(page, "Rose beds");

      const update = (source: string, version: string, destination: string) => [
        "library",
        "save",
        source,
        "--in",
        id,
        "--version",
        version,
        "--path",
        destination,
        "--note",
        "Update the tour",
      ];

      assert.contains(yield* refusal(...update(page, "1", "../index.html")), "relative path");
      assert.contains(yield* refusal(...update(page, "1", ".")), "including the filename");
      assert.contains(yield* refusal(...update(page, "1", "pages/")), "including the filename");
      assert.contains(yield* refusal(...update(page, "1", "index.html"), page), "one file");
      assert.match(JSON.parse(yield* cli(...update(page, "1", "pages/index.html"))), {
        files: [{ path: "pages/index.html" }],
        version: 2,
      });
      const read = (file: string) => cli("library", id, "--path", file);
      assert.contains(yield* read("index.html"), "Home");
      assert.contains(yield* read("pages/index.html"), "Rose beds");
      yield* fs.writeFileString(page, "Lily beds");
      assert.match(JSON.parse(yield* cli(...update(path.dirname(page) + "/", "2", "pages"))), {
        files: [{ path: "pages/index.html" }],
        version: 3,
      });
      assert.contains(yield* read("index.html"), "Home");
      assert.contains(yield* read("pages/index.html"), "Lily beds");
      yield* fs.writeFileString(path.join(site, "index.html"), "Garden");
      yield* fs.writeFileString(page, "Garden map");
      assert.match(JSON.parse(yield* cli(...update(site, "3", "."))), {
        files: [{ path: "index.html" }, { path: "pages/index.html" }],
        version: 4,
      });
      assert.contains(yield* read("index.html"), "Garden");
      assert.contains(yield* read("pages/index.html"), "Garden map");
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "a tidy-up previews, applies and undoes a batch by change ID",
  liveEffect(() =>
    Effect.gen(function* () {
      const { cli, refusal, folder, fs } = yield* clients;
      const file = path.join(folder, "Birds.md");
      yield* fs.writeFileString(file, "Wrens");

      const { id } = yield* savedEntry(
        yield* cli(
          "library",
          "save",
          file,
          "--create",
          "Counts",
          "--agreed",
          "--keep-together",
          "--note",
          "Start survey",
        ),
      );

      const found = yield* Schema.decodeEffect(
        Schema.fromJsonString(
          Schema.Struct({ files: Schema.NonEmptyArray(Schema.Struct({ id: Schema.String })) }),
        ),
      )(yield* cli("library", "show", id));

      const child = found.files[0].id;

      const steps = [
        { action: "rename", id: child, name: "Wrens.md" },
        { action: "pin", id: child, pinned: true },
      ];

      const change = crypto.randomUUID();

      const organize = [
        "library",
        "organize",
        "--change",
        change,
        "--steps",
        JSON.stringify(steps),
      ];

      const show = () => cli("library", "show", child);
      assert.match(JSON.parse(yield* cli(...organize, "--preview")), { preview: true });
      assert.match(JSON.parse(yield* show()), { name: "Birds.md", pinned: false });
      assert.match(JSON.parse(yield* cli(...organize)), { preview: false, change });
      assert.match(JSON.parse(yield* show()), { name: "Wrens.md", pinned: true });
      yield* cli("library", "organize", "--undo", change);
      assert.match(JSON.parse(yield* show()), { name: "Birds.md", pinned: false });
      assert.contains(
        yield* refusal("library", "organize", "--steps", JSON.stringify([{ action: "move", id }])),
        "steps.0.in",
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

const organize = (steps: readonly Schema.JsonObject[]) => [
  "library",
  "organize",
  "--steps",
  JSON.stringify(steps),
];

test(
  "website details and restores use the start page saved with each version",
  liveEffect(() =>
    Effect.gen(function* () {
      const { cli, folder, fs, dashboard } = yield* clients;
      const site = path.join(folder, "garden");
      yield* fs.makeDirectory(site);
      yield* fs.writeFileString(path.join(site, "index.html"), "Home");
      yield* fs.writeFileString(path.join(site, "map.html"), "Map");

      const { id, files } = yield* savedEntry(
        yield* cli("library", "save", site, "--create", "Garden", "--agreed", "--note", "Publish"),
      );

      const home = files.find((file) => file.name === "index.html");
      const map = files.find((file) => file.name === "map.html");
      assert(home && map);
      yield* cli(...organize([{ action: "settings", id, opensTo: map.id }]));
      const show = (...args: string[]) => cli("library", "show", id, "--only", "details", ...args);
      assert.match(JSON.parse(yield* show()), { version: 2, startPage: "map.html" });
      assert.match(JSON.parse(yield* show("--version", "1")), {
        startPage: "index.html",
        folder: { openingFile: home.id },
      });
      yield* cli(...organize([{ action: "restoreVersion", id, version: 1 }]));
      assert.match(JSON.parse(yield* show()), {
        version: 3,
        startPage: "index.html",
        folder: { opensTo: home.id },
      });
      yield* cli(...organize([{ action: "trash", id: map.id }]));
      const owner = yield* dashboard;
      yield* owner("EraseFromLibrary", { item: map.id, version: null });
      const deleted = yield* show("--version", "2");
      assert.match(JSON.parse(deleted), { startPage: null });
      assert(!deleted.includes('"openingFile"'));
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "an earlier document folder keeps its opening file and shows the archive count",
  liveEffect(() =>
    Effect.gen(function* () {
      const { cli, folder, fs } = yield* clients;
      const docs = path.join(folder, "docs");
      yield* fs.makeDirectory(docs);
      yield* fs.writeFileString(path.join(docs, "notes.md"), "Notes");
      yield* fs.writeFileString(path.join(docs, "plan.md"), "Plan");

      const { id, files } = yield* savedEntry(
        yield* cli(
          "library",
          "save",
          docs,
          "--create",
          "Plans",
          "--agreed",
          "--keep-together",
          "--opens-to",
          "plan.md",
          "--note",
          "First draft",
        ),
      );

      const plan = files.find((file) => file.name === "plan.md");
      assert(plan);
      yield* cli(...organize([{ action: "settings", id, opensTo: null }]));
      const first = yield* cli("library", "show", id, "--only", "details", "--version", "1");
      assert.match(JSON.parse(first), { folder: { openingFile: plan.id, archived: 0 } });
      yield* cli(...organize([{ action: "settings", id, opensTo: plan.id }]));
      const automatic = yield* cli("library", "show", id, "--only", "details", "--version", "2");
      assert(!automatic.includes('"opensTo"'));
      assert.contains(automatic, '"openingFile"');
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "a refused undo names the destination for a move back into another project",
  liveEffect(() =>
    Effect.gen(function* () {
      const { client, cli, refusal } = yield* clients;
      const orchard = crypto.randomUUID();
      const barn = crypto.randomUUID();
      const beds = crypto.randomUUID();
      const id = crypto.randomUUID();
      const change = crypto.randomUUID();

      yield* client("Create", {
        projectId: orchard,
        commandId: crypto.randomUUID(),
        name: "Orchard",
      });
      yield* client("Create", { projectId: barn, commandId: crypto.randomUUID(), name: "Barn" });

      yield* cli(
        ...organize([
          { action: "create", id: beds, name: "Beds", project: orchard },
          { action: "create", id, name: "Seeds", in: beds },
        ]),
      );
      yield* cli(...organize([{ action: "move", id, project: barn }]), "--change", change);
      const error = yield* refusal("library", "organize", "--undo", change);

      assert.match(JSON.parse(error.trim().split("\n").at(-1) ?? ""), {
        reason: "InAnotherProject",
        entries: [
          {
            id,
            name: "Seeds",
            project: "Orchard",
            to: { folder: beds, path: ["Orchard", "Beds"] },
          },
        ],
      });
      assert.contains(error, "new readers");
      yield* cli(...organize([{ action: "move", id, in: beds }]), "--preview");
      assert.match(JSON.parse(yield* cli("library", "show", id)), { project: barn });
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "Keep together needs agreement on an existing folder and cannot be set on the project folder",
  liveEffect(() =>
    Effect.gen(function* () {
      const { cli, refusal } = yield* clients;

      const { projectId } = yield* Schema.decodeEffect(
        Schema.fromJsonString(Schema.Struct({ projectId: Schema.String })),
      )(yield* cli("projects", "create", "Nursery"));

      const id = crypto.randomUUID();
      const create = { action: "create", id, project: projectId, name: "Plants" };
      const settings = { action: "settings", id, keepTogether: true };

      yield* cli(...organize([create, settings]), "--preview");
      yield* cli(...organize([create]));
      const change = organize([settings]);
      assert.contains(yield* refusal(...change, "--preview"), "NeedsAgreement");

      const { parent } = yield* Schema.decodeEffect(
        Schema.fromJsonString(Schema.Struct({ parent: Schema.String })),
      )(yield* cli("library", "show", id));

      assert.contains(yield* refusal("library", "show", "--item", parent), "update your client");
      assert.contains(yield* refusal("library", "display", parent), "ordinary folder");
      yield* cli(...change, "--agreed");
      assert.contains(
        yield* refusal(...organize([{ ...settings, id: parent }]), "--agreed"),
        "ProjectFolder",
      );
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);
