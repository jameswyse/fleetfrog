import { NodeServices } from "@effect/platform-node";
import { Effect } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { assert, test } from "ubqtest";

import { installation } from "@fleetfrog/hub/testInstallation";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { cliPath } from "./testCli.ts";

test(
  "the CLI prints the hub's guide as a JSON string when piped",
  liveEffect(() =>
    Effect.gen(function* () {
      const { signIn, grant } = yield* installation;
      const { env } = yield* grant(yield* signIn("owner"), "read");
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

      const guide = yield* spawner.string(ChildProcess.make(cliPath, ["guide"], { env }));

      assert.match(JSON.parse(guide), /^# FleetFrog\n\n/);
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

test(
  "the CLI run without a command prints the same help as --help, and no error",
  liveEffect(() =>
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

      const [alone, help] = yield* Effect.forEach([[], ["--help"]], (args) =>
        spawner.string(ChildProcess.make(cliPath, args), {
          includeStderr: true,
        }),
      );

      assert.contains(help, "library");
      assert.equal(alone, help);
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);
