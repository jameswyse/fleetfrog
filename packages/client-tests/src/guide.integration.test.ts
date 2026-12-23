import { NodeServices } from "@effect/platform-node";
import { Effect } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { assert, test } from "ubqtest";

import { installation } from "@fleetfrog/hub/testInstallation";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { cliPath } from "./testCli.ts";

test(
  "the CLI prints the hub's guide as text an agent can read, not as JSON",
  liveEffect(() =>
    Effect.gen(function* () {
      const { signIn, grant } = yield* installation;
      const { env } = yield* grant(yield* signIn("owner"), "read");
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

      const guide = yield* spawner.string(
        ChildProcess.make(process.execPath, [cliPath, "guide"], { env }),
      );

      assert.match(guide, /^# FleetFrog\n\n/);
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);
