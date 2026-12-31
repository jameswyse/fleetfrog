import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { Effect, FileSystem, Schema, Stream } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { ChildProcess } from "effect/process";
import { assert, test } from "ubqtest";

import { execute, installation, installationWithMachine } from "@fleetfrog/hub/testInstallation";
import { eventsPerWindow, historyPageSize } from "@fleetfrog/protocol/domain/history";
import { maximumFiles } from "@fleetfrog/protocol/library/libraryFiles";
import { itemsPerPage } from "@fleetfrog/protocol/library/libraryItem";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { cliProcess, serve, success } from "./testCli.ts";

const decodeFailure = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ reason: Schema.String, message: Schema.String })),
);

const run = Effect.fnUntraced(function* (
  args: readonly string[],
  env: Record<string, string> = {},
  cwd?: string,
) {
  const child = yield* cliProcess(args, {
    env,
    cwd,
  });

  const [output, errors, exitCode] = yield* Effect.all(
    [
      child.stdout.pipe(Stream.decodeText(), Stream.mkString),
      child.stderr.pipe(Stream.decodeText(), Stream.mkString),
      child.exitCode,
    ],
    { concurrency: "unbounded" },
  );

  return { output, exitCode, errors };
}, Effect.scoped);

test(
  "repo and project lookups find the checkout from a nested folder",
  liveEffect(() =>
    Effect.gen(function* () {
      const { grant, scan, signIn } = yield* installationWithMachine;
      const { client, env } = yield* grant(yield* signIn("owner"), "edit");
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped();
      const cwd = path.join(root, "src", "nested");
      yield* fs.makeDirectory(cwd, { recursive: true });
      yield* fs.makeDirectory(path.join(root, "src", ".git"));

      for (const args of [
        ["init", "--quiet"],
        ["remote", "add", "origin", "https://example.test/backend.git"],
      ]) {
        const git = yield* ChildProcess.make("git", args, {
          cwd: root,
          env: { HOME: root, PATH: "/usr/bin:/bin", GIT_CONFIG_NOSYSTEM: "1" },
        });

        assert.equal<number>(yield* git.exitCode, 0);
      }

      yield* scan("backend");
      const projectId = crypto.randomUUID();
      const key = "remote:example.test/backend";
      yield* execute(client, {
        _tag: "Create",
        projectId,
        name: "Orchard",
        commandId: crypto.randomUUID(),
      });
      yield* execute(client, {
        _tag: "Link",
        projectId,
        key,
        linkId: crypto.randomUUID(),
        purpose: "API",
        commandId: crypto.randomUUID(),
      });

      const repo = yield* run(["repos", "show"], env, cwd);
      assert.equal<number>(repo.exitCode, 0);
      assert.match(JSON.parse(repo.output), { repositories: [{ key }] });
      const projects = yield* run(["projects", "find"], env, cwd);
      assert.equal<number>(projects.exitCode, 0);
      assert.match(JSON.parse(projects.output), { matches: [{ projectId }] });
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "a mistyped command and a missing flag print nothing to standard output, and say how to get help",
  liveEffect(() =>
    Effect.gen(function* () {
      const results = yield* Effect.forEach(
        [
          ["sesions", "list"],
          ["sessions", "show"],
          ["sessions", "show", "--sesion", "x"],
          ["repos", "--page=-1"],
          ["actions", "run", "batch", "--target", "batch", "--yes"],
          ["library", "save", "drawing.pdf", "--item", "drawing"],
          ["settings", "set", "machines", "custom-name=Studio", "--yes"],
        ],
        (args) => run(args),
        { concurrency: 3 },
      );

      for (const { output, exitCode, errors } of results) {
        assert.equal(output, "");
        assert.equal<number>(exitCode, 2);
        assert.contains(decodeFailure(errors).message, "--help");
      }

      assert.contains(results[1]?.errors ?? "", "<session>");
      assert.contains(results[2]?.errors ?? "", "Unknown option");
      assert.notContains(results[2]?.errors ?? "", "--sesion");
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "unrecognised options and their values stay out of errors",
  liveEffect(() =>
    Effect.gen(function* () {
      const [elsewhere, nowhere] = yield* Effect.all(
        [
          run(["projects", "show", "--item", "private"]),
          run(["projects", "show", "--files", "private"]),
        ],
        { concurrency: 2 },
      );

      assert.contains(decodeFailure(elsewhere.errors).message, "Unknown option");
      assert.notContains(elsewhere.errors, "private");
      assert.notContains(nowhere.errors, "--files");
      assert.notContains(nowhere.errors, "private");
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "a malformed ID is refused without printing it, even by a command that prints its IDs for a retry",
  liveEffect(() =>
    Effect.gen(function* () {
      const { output, errors } = yield* run([
        "projects",
        "create",
        "Orchard",
        "--project=private-project",
        "--command-id=private-command",
      ]);

      assert.equal(output, "");
      assert.contains(decodeFailure(errors).message, "project: Expected a UUID");
      assert.notContains(errors, "private");
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "a file named like an earlier flag is saved under its own name",
  liveEffect(() =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const folder = yield* fs.makeTempDirectoryScoped();
      yield* fs.writeFileString(path.join(folder, "--project-id"), "Pears.");

      const { errors } = yield* run(
        ["library", "save", "--title", "Orchard", "--", "--project-id"],
        {},
        folder,
      );

      assert.contains(errors, "fleetfrog login");
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "a command's help gives the largest limit it accepts",
  liveEffect(() =>
    Effect.gen(function* () {
      const limits = [
        [["sessions", "list"], historyPageSize],
        [["sessions", "show"], eventsPerWindow],
        [["library", "search"], itemsPerPage],
        [["problems", "list"], null],
      ] as const;

      const helps = yield* Effect.forEach(limits, ([command]) => run([...command, "--help"]), {
        concurrency: 4,
      });

      for (const [index, [, largest]] of limits.entries()) {
        const option = helps[index]?.output.split("\n").find((line) => line.includes("--limit"));
        assert(option);
        assert.equal(option.match(/\d+/)?.[0] ?? null, largest?.toString() ?? null);
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "a command's help lists the values a flag accepts",
  liveEffect(() =>
    Effect.gen(function* () {
      const change = yield* run(["settings", "set", "--help"]);
      assert.contains(change.output, "field=value");
      assert.notContains(change.output, "actions-list");
      const { output } = yield* run(["usage", "show", "--help"]);
      const option = output.split("\n").find((line) => line.includes("--by"));
      assert.contains(option ?? "", "agent, model, project, repository, branch, machine, day");
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "too many files to save are refused without reading them",
  liveEffect(() =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const folder = yield* fs.makeTempDirectoryScoped();

      yield* Effect.forEach(
        Array.from({ length: maximumFiles + 1 }, (_, index) => path.join(folder, `${index}.png`)),
        (file) => fs.writeFileString(file, "", { mode: 0o000 }),
        { concurrency: 50, discard: true },
      );

      const { output, exitCode, errors } = yield* run(
        ["library", "save", folder, "--title", "Heron"],
        yield* serve(() => HttpServerResponse.empty()),
      );

      assert.equal(output, "");
      assert.notEqual<number>(exitCode, 0);

      assert.contains(errors, String(maximumFiles));
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "a folder update without --path explains the destinations before contacting the hub",
  liveEffect(() =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const site = yield* fs.makeTempDirectoryScoped();
      const pages = path.join(site, "pages");
      yield* fs.makeDirectory(pages);
      yield* fs.writeFileString(path.join(pages, "index.html"), "Tour");
      const requests: string[] = [];

      const env = yield* serve(({ tag }) => {
        requests.push(tag);

        return HttpServerResponse.empty();
      });

      const options = ["--in", crypto.randomUUID(), "--version", "1", "--note", "New page"];

      for (const [source, cwd, root, nested] of [
        ["pages/index.html", site, "index.html", "pages/index.html"],
        ["index.html", pages, "index.html", "pages/index.html"],
        ["pages/", site, ".", "pages"],
      ] as const) {
        const result = yield* run(["library", "save", source, ...options], env, cwd);
        assert.notEqual<number>(result.exitCode, 0);
        const { message } = decodeFailure(result.errors);
        assert.contains(message, source);
        assert.contains(message, `--path ${root}`);
        assert.contains(message, `--path ${nested}`);
      }

      assert.deepEqual(requests, []);
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "a read from the wrong address names it, and a write there still says the result is unknown",
  liveEffect(() =>
    Effect.gen(function* () {
      const address = "http://127.0.0.1:9";
      const env = { FLEETFROG_HUB_URL: address, FLEETFROG_TOKEN: "token" };

      const [read, download, write] = yield* Effect.all(
        [
          run(["projects", "list"], env),
          run(["library", "download", crypto.randomUUID()], env),
          run(["projects", "create", "Orchard"], env),
        ],
        { concurrency: 3 },
      );

      assert.contains(decodeFailure(read.errors).message, address);
      assert.contains(decodeFailure(download.errors).message, address);
      assert.contains(write.errors, '"outcome":"Unknown"');
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "an unknown session or project says it wasn't found",
  liveEffect(() =>
    Effect.gen(function* () {
      const { signIn, grant, setSessionAccess } = yield* installation;
      const owner = yield* signIn("owner");
      const { id, env } = yield* grant(owner, "edit");
      yield* setSessionAccess(owner, id, true);
      const unknown = crypto.randomUUID();

      const refusals = yield* Effect.forEach(
        [
          ["sessions", "show", unknown],
          ["sessions", "timeline", unknown],
          ["sessions", "search", "pond", "--session", unknown],
          ["sessions", "search", "pond", "--project", unknown],
          ["sessions", "list", "--project", unknown],
          ["usage", "show", "--project", unknown],
          ["projects", "show", unknown],
          ["problems", "list", unknown],
        ],
        (args) => run(args, env),
        { concurrency: 4 },
      );

      for (const { errors } of refusals) {
        assert.match(decodeFailure(errors), { reason: "Denied", message: /not found/i });
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "an unreadable reply suggests updating the CLI and warns only about changes",
  liveEffect(() =>
    Effect.gen(function* () {
      const requests: string[] = [];

      const env = yield* serve(({ id, tag }) => {
        requests.push(tag);

        return success(id, { detail: "private" });
      });

      const read = yield* run(["projects", "list"], env);
      const write = yield* run(["projects", "create", "Orchard"], env);

      for (const { output, errors, exitCode } of [read, write]) {
        assert.equal(output, "");
        assert.notEqual<number>(exitCode, 0);
        assert.contains(errors, "Couldn't read the hub's reply");
        assert.contains(errors, "Update fleetfrog");
        assert.notContains(errors, "Check the hub");
        assert.notContains(errors, "private");
      }

      assert.notContains(read.errors, "saved");
      assert.contains(write.errors, "may have been saved");
      assert.contains(write.errors, '"outcome":"Unknown"');
      assert.deepEqual(requests, ["ReadProjects", "Create"]);
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "the CLI retries a create after a proxy error",
  liveEffect(() =>
    Effect.gen(function* () {
      let creates = 0;

      const env = yield* serve(({ id, payload }) =>
        ++creates === 1
          ? HttpServerResponse.text("Bad gateway\n", { status: 502 })
          : success(id, { ...payload, status: "Saved", revision: 1 }),
      );

      const created = yield* run(["projects", "create", "Orchard"], env);
      assert.match(JSON.parse(created.output), { status: "Saved" });
      assert.equal(creates, 2);
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

const upload = Effect.fnUntraced(function* (first: HttpServerResponse.HttpServerResponse) {
  const fs = yield* FileSystem.FileSystem;
  const folder = yield* fs.makeTempDirectoryScoped();
  const file = path.join(folder, "pear.txt");
  yield* fs.writeFileString(file, "Pear");

  const save = crypto.randomUUID();
  const item = crypto.randomUUID();
  const saved = { _tag: "Saved", save, item, version: 1 };

  const uploading = {
    _tag: "Uploading",
    save,
    item,
    address: "/library-uploads/mock",
    expiresAt: "2026-06-03T10:00:00.000Z",
    waiting: ["pear.txt"],
  };

  let uploads = 0;

  const env = yield* serve(
    ({ id }) => success(id, uploads === 0 ? uploading : saved),
    HttpRouter.add(
      "PUT",
      "/library-uploads/mock/pear.txt",
      Effect.sync(() => (++uploads === 1 ? first : HttpServerResponse.jsonUnsafe(saved))),
    ),
  );

  const result = yield* run(["library", "save", "--title", "Pear", "--save", save, file], env);

  return { ...result, uploads, item, save };
}, Effect.provide(NodeServices.layer));

test(
  "the CLI retries an upload after a storage outage",
  liveEffect(() =>
    Effect.gen(function* () {
      const { output, uploads, item, save } = yield* upload(
        HttpServerResponse.text("Storage unavailable", { status: 503 }),
      );

      assert.match(JSON.parse(output), { receipt: { item, save } });
      assert.equal(uploads, 2);
    }),
  ),
);

test(
  "the CLI warns about an unreadable upload receipt or refusal without retrying",
  liveEffect(() =>
    Effect.gen(function* () {
      for (const reply of [
        HttpServerResponse.jsonUnsafe({ _tag: "NewReceipt" }),
        HttpServerResponse.jsonUnsafe(
          { _tag: "LibraryUnavailable", reason: "NewReason" },
          { status: 503 },
        ),
      ]) {
        const { errors, uploads } = yield* upload(reply);
        assert.equal(uploads, 1);
        assert.contains(errors, "Update fleetfrog");
        assert.contains(errors, "may have been saved");
        assert.contains(errors, '"outcome":"Unknown"');
      }
    }),
  ),
);

test(
  "the CLI keeps the conflict details when another save takes a name during upload",
  liveEffect(() =>
    Effect.gen(function* () {
      const id = crypto.randomUUID();

      const conflict = {
        _tag: "NameTaken",
        id,
        name: "pear.txt",
        folder: false,
        version: 2,
        description: "Sketch of the new bed",
      };

      const { errors, uploads } = yield* upload(
        HttpServerResponse.jsonUnsafe(
          { _tag: "LibraryRefused", reason: conflict },
          { status: 409 },
        ),
      );

      assert.equal(uploads, 1);
      assert.match(JSON.parse(errors.trim().split("\n").at(-1) ?? ""), {
        reason: "NameTaken",
        id,
        version: 2,
        description: conflict.description,
      });
    }),
  ),
);
