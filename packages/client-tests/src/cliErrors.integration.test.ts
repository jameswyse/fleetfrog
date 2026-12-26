import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { Effect, FileSystem, Schema, Stream } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { ChildProcess } from "effect/process";
import { assert, test } from "ubqtest";

import { installation } from "@fleetfrog/hub/testInstallation";
import { eventsPerWindow, historyPageSize } from "@fleetfrog/protocol/domain/history";
import { maximumFiles } from "@fleetfrog/protocol/library/libraryFiles";
import { itemsPerPage } from "@fleetfrog/protocol/library/libraryItem";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { cliPath, serve, success } from "./testCli.ts";

const decodeFailure = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ reason: Schema.String, message: Schema.String })),
);

const run = Effect.fnUntraced(function* (
  args: readonly string[],
  env: Record<string, string> = {},
  cwd?: string,
) {
  const child = yield* ChildProcess.make(process.execPath, [path.resolve(cliPath), ...args], {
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
  "a mistyped command and a missing flag print nothing to standard output, and say how to get help",
  liveEffect(() =>
    Effect.gen(function* () {
      const results = yield* Effect.forEach(
        [
          ["hstory-sessions"],
          ["history-session"],
          ["history-session", "--sesion", "x"],
          ["repos", "--page=-1"],
        ],
        (args) => run(args),
        { concurrency: 3 },
      );

      for (const { output, exitCode, errors } of results) {
        assert.equal(output, "");
        assert.notEqual<number>(exitCode, 0);
        assert.contains(decodeFailure(errors).message, "--help");
      }

      assert.contains(results[1]?.errors ?? "", "session: Required");
      assert.contains(results[2]?.errors ?? "", "Did you mean --session?");
      assert.notContains(results[2]?.errors ?? "", "--sesion");
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "a flag that belongs to another command is named, and one that no command has isn't",
  liveEffect(() =>
    Effect.gen(function* () {
      const [elsewhere, nowhere] = yield* Effect.all(
        [run(["read", "--item", "private"]), run(["read", "--files", "private"])],
        { concurrency: 2 },
      );

      assert.contains(decodeFailure(elsewhere.errors).message, "This command doesn't have --item.");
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
        "create",
        "--name=Orchard",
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
        ["library-save", "--title", "Orchard", "--", "--project-id"],
        {},
        folder,
      );

      assert.contains(errors, '"reason":"Configuration"');
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "a command's help gives the largest limit it accepts",
  liveEffect(() =>
    Effect.gen(function* () {
      const limits = [
        ["history-sessions", historyPageSize],
        ["history-session", eventsPerWindow],
        ["library-search", itemsPerPage],
        ["problems", null],
      ] as const;

      const helps = yield* Effect.forEach(limits, ([command]) => run([command, "--help"]), {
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
      const change = yield* run(["act", "--help"]);
      assert.contains(change.output, "described by actions.");
      assert.notContains(change.output, "actions-list");
      const { output } = yield* run(["history-usage", "--help"]);
      const option = output.split("\n").find((line) => line.includes("--by"));
      assert.contains(
        option ?? "",
        "Use agent, model, project, repository, branch, machine or day.",
      );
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

      const { output, exitCode, errors } = yield* run(["library-save", folder, "--title", "Heron"]);
      assert.equal(output, "");
      assert.notEqual<number>(exitCode, 0);
      assert.contains(errors, '"reason":"Invalid"');
      assert.contains(errors, String(maximumFiles));
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "a read from the wrong address names it, and a write there still says the result is unknown",
  liveEffect(() =>
    Effect.gen(function* () {
      const address = "http://127.0.0.1:9";
      const env = { FLEETFROG_HUB_URL: address, FLEETFROG_PROJECTS_TOKEN: "token" };

      const [read, download, write] = yield* Effect.all(
        [
          run(["list"], env),
          run(["library-download", "--item", crypto.randomUUID(), "--to", "/nowhere"], env),
          run(["create", "--name", "Orchard"], env),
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
          ["history-session", "--session", unknown],
          ["history-timeline", "--session", unknown],
          ["history-search", "--text", "pond", "--session", unknown],
          ["history-search", "--text", "pond", "--project", unknown],
          ["history-sessions", "--project", unknown],
          ["history-usage", "--project", unknown],
          ["read", "--project", unknown],
          ["problems", "--project", unknown],
          ["read", "--project-id", unknown],
          ["library-search", `--project-id=${unknown}`],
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

      const read = yield* run(["list"], env);
      const write = yield* run(["create", "--name", "Orchard"], env);

      for (const { output, errors, exitCode } of [read, write]) {
        assert.equal(output, "");
        assert.notEqual<number>(exitCode, 0);
        assert.contains(errors, "Couldn't read the hub's reply");
        assert.contains(errors, "Update fleetfrog-cli");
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

      const created = yield* run(["create", "--name", "Orchard"], env);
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
    address: "/uploads",
    expiresAt: "2026-06-03T10:00:00.000Z",
    waiting: ["pear.txt"],
  };

  let uploads = 0;

  const env = yield* serve(
    ({ id }) => success(id, uploads === 0 ? uploading : saved),
    HttpRouter.add(
      "PUT",
      "/uploads/pear.txt",
      Effect.sync(() => (++uploads === 1 ? first : HttpServerResponse.jsonUnsafe(saved))),
    ),
  );

  const result = yield* run(["library-save", "--title", "Pear", "--save", save, file], env);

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
        assert.contains(errors, "Update fleetfrog-cli");
        assert.contains(errors, "may have been saved");
        assert.contains(errors, '"outcome":"Unknown"');
      }
    }),
  ),
);
