import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { Effect, FileSystem, Stream } from "effect";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { cliProcess, laterHub } from "./testCli.ts";

test(
  "SSH resolves each machine name and passes only a validated destination to OpenSSH",
  liveEffect(() =>
    Effect.gen(function* () {
      const machineId = crypto.randomUUID();

      const machine = {
        machineId,
        label: "Workshop",
        hostname: "workshop.example",
        sshName: "worker@workbench",
      };

      const hub = yield* laterHub({
        "machines-list": {
          machines: [
            machine,
            { machineId: crypto.randomUUID(), label: "Greenhouse", hostname: "greenhouse.example" },
            {
              machineId: crypto.randomUUID(),
              label: "Hostile",
              hostname: "valid.example",
              sshName: "-oProxyCommand=evil",
            },
            { machineId: crypto.randomUUID(), label: "Other workshop", hostname: "workSHOP" },
          ],
        },
      });

      const fs = yield* FileSystem.FileSystem;
      const folder = yield* fs.makeTempDirectoryScoped();
      const ssh = path.join(folder, "ssh");

      yield* fs.writeFileString(
        ssh,
        '#!/bin/sh\n[ -z "${FLEETFROG_TOKEN+x}" ] || exit 99\nprintf \'%s\\n\' "$@"\n',
      );
      yield* fs.chmod(ssh, 0o700);

      const run = Effect.fnUntraced(function* (name: string) {
        const process = yield* cliProcess(["ssh", name], {
          env: { ...hub, PATH: folder },
          stdout: "pipe",
          stderr: "pipe",
        });

        return yield* Effect.all(
          {
            stdout: process.stdout.pipe(Stream.decodeText(), Stream.mkString),
            stderr: process.stderr.pipe(Stream.decodeText(), Stream.mkString),
            code: process.exitCode,
          },
          { concurrency: "unbounded" },
        );
      });

      for (const name of ["worker@workbench", "workshop.example", machineId]) {
        const result = yield* run(name);
        assert.equal<number>(result.code, 0);
        assert.equal(result.stdout, "-a\n--\nworker@workbench\n");
        assert.contains(result.stderr, "Connecting to worker@workbench.");
      }

      const fallback = yield* run("Greenhouse");
      assert.equal<number>(fallback.code, 0);
      assert.equal(fallback.stdout, "-a\n--\ngreenhouse.example\n");
      assert.contains(fallback.stderr, "using the machine's hostname");

      const hostile = yield* run("Hostile");
      assert.equal<number>(hostile.code, 1);
      assert.equal(hostile.stdout, "");
      assert.contains(hostile.stderr, "SSH name is invalid");

      const ambiguous = yield* run("Workshop");
      assert.equal<number>(ambiguous.code, 1);
      assert.equal(ambiguous.stdout, "");
      assert.contains(ambiguous.stderr, "More than one machine matches");
      assert.contains(ambiguous.stderr, "Other workshop");
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);
