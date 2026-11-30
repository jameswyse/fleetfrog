import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { Duration, Effect, Option, Schedule } from "effect";
import { assert, describe, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { temporaryDirectory } from "../testing/temporaryDirectory.ts";
import { runProgram } from "./runTool.ts";

const touchLater = (marker: string, timeout: Duration.Duration) =>
  runProgram({
    executable: "/bin/sh",
    args: ["-c", `sleep 1; touch "$0"`, marker],
    timeout,
  });

describe("runProgram", () => {
  test(
    "leaves the program running when nobody waits for it",
    liveEffect(() =>
      Effect.gen(function* () {
        const marker = path.join(yield* temporaryDirectory("fleetfrog-program-"), "finished");

        yield* touchLater(marker, Duration.seconds(10)).pipe(
          Effect.timeoutOption(Duration.millis(100)),
        );

        const touched = yield* Effect.sync(() => existsSync(marker)).pipe(
          Effect.repeat({ until: (exists) => exists, schedule: Schedule.spaced("50 millis") }),
          Effect.timeoutOption(Duration.seconds(10)),
        );

        assert.deepEqual(touched, Option.some(true));
      }),
    ),
  );

  test(
    "stops a program that runs past its timeout",
    liveEffect(() =>
      Effect.gen(function* () {
        const directory = yield* temporaryDirectory("fleetfrog-program-");
        const marker = path.join(directory, "finished");
        const pidFile = path.join(directory, "group");

        const result = yield* runProgram({
          executable: "/bin/sh",
          args: ["-c", `echo $$ > "$1"; sleep 1; touch "$0"`, marker, pidFile],
          timeout: Duration.millis(300),
        });

        const group = Number(readFileSync(pidFile, "utf8"));

        assert.equal(result._tag, "TimedOut");
        assert.throws(() => process.kill(-group, 0), { code: "ESRCH" });
        assert.equal(existsSync(marker), false);
      }),
    ),
  );

  test(
    "kills a program that ignores the request to stop",
    liveEffect(() =>
      Effect.gen(function* () {
        const result = yield* runProgram({
          executable: "/bin/sh",
          args: ["-c", "trap '' TERM; sleep 30"],
          timeout: Duration.millis(100),
          stopGrace: Duration.millis(300),
        }).pipe(Effect.timeoutOption(Duration.seconds(3)));

        assert.deepEqual(result, Option.some({ _tag: "TimedOut", output: "" }));
      }),
    ),
  );

  test(
    "stops a descendant that outlives the program before giving up on it",
    liveEffect(() =>
      Effect.gen(function* () {
        const pidFile = path.join(yield* temporaryDirectory("fleetfrog-program-"), "group");

        const result = yield* runProgram({
          executable: "/bin/sh",
          args: ["-c", `echo $$ > "$0"; sh -c "trap '' TERM; sleep 30" & wait`, pidFile],
          timeout: Duration.millis(300),
          stopGrace: Duration.millis(300),
        });

        const group = Number(readFileSync(pidFile, "utf8"));

        assert.equal(result._tag, "TimedOut");
        assert.throws(() => process.kill(-group, 0), { code: "ESRCH" });
      }),
    ),
  );

  test(
    "collects the program's output and exit code",
    liveEffect(() =>
      Effect.gen(function* () {
        assert.deepEqual(
          yield* runProgram({
            executable: "/bin/sh",
            args: ["-c", "echo first >&2; sleep 0.2; echo second; exit 3"],
            timeout: Duration.seconds(10),
          }),
          { _tag: "Exited", code: 3, signal: null, output: "first\nsecond\n" },
        );
      }),
    ),
  );

  test(
    "finishes when the program leaves a process holding its output",
    liveEffect(() =>
      Effect.gen(function* () {
        const holder = path.join(yield* temporaryDirectory("fleetfrog-program-"), "holder");

        yield* Effect.addFinalizer(() =>
          Effect.try(() => process.kill(Number.parseInt(readFileSync(holder, "utf8"), 10))).pipe(
            Effect.ignore,
          ),
        );

        const result = yield* runProgram({
          executable: "/bin/sh",
          args: ["-c", `sleep 5 & echo $! > "$0"; echo started`, holder],
          timeout: Duration.seconds(10),
        }).pipe(Effect.timeoutOption(Duration.seconds(3)));

        assert.deepEqual(
          result,
          Option.some({ _tag: "Exited", code: 0, signal: null, output: "started\n" }),
        );
      }),
    ),
  );
});
