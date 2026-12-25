import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { Effect, FileSystem, Schema, Stream } from "effect";
import { ChildProcess } from "effect/process";
import { assert, test } from "ubqtest";

import { installation } from "@fleetfrog/hub/testInstallation";
import { eventsPerWindow, historyPageSize } from "@fleetfrog/protocol/domain/history";
import { maximumFiles } from "@fleetfrog/protocol/library/libraryFiles";
import { itemsPerPage } from "@fleetfrog/protocol/library/libraryItem";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { cliPath } from "./testCli.ts";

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
        [["hstory-sessions"], ["history-session"], ["history-session", "--sesion", "x"]],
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
