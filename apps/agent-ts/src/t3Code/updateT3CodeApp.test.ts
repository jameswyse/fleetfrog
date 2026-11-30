import { Duration, Effect, Fiber, Predicate } from "effect";
import { assert, describe, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { fakeT3CodeApp, installFakeT3CodeCli } from "../testing/fakeT3CodeApp.ts";
import { temporaryDirectory } from "../testing/temporaryDirectory.ts";
import { updateT3CodeApp } from "./updateT3CodeApp.ts";

import type { FakeAppSocket } from "../testing/fakeT3CodeApp.ts";

const offered = [
  {
    _tag: "Chunk",
    requestId: "1",
    values: [
      {
        type: "complete",
        result: {
          targetVersion: "0.0.47",
          method: "desktop-app",
          desktopUpdateToken: "prepared-1",
        },
      },
    ],
  },
  { _tag: "Exit", requestId: "1", exit: { _tag: "Success", value: null } },
];

const setUp = (options: {
  readonly onPrepare?: (socket: FakeAppSocket) => void;
  readonly stallHandshake?: boolean;
}) =>
  Effect.gen(function* () {
    const home = yield* temporaryDirectory("fleetfrog-t3app-update-");
    const calls = installFakeT3CodeCli(home);

    const app = yield* fakeT3CodeApp({
      onPrepare: options.onPrepare ?? (() => {}),
      stallHandshake: options.stallHandshake ?? false,
    });

    const revocations = () => calls().filter((call) => call.startsWith("auth session revoke"));

    const update = (recheck: Effect.Effect<void> = Effect.void) =>
      updateT3CodeApp({
        home,
        port: app.port,
        version: "0.0.47",
        recheck,
        connectTimeout: Duration.millis(200),
      });

    return { received: app.received, revocations, update };
  });

const tags = (received: ReadonlyArray<unknown>) =>
  received.flatMap((message) => (Predicate.hasProperty(message, "tag") ? [message.tag] : []));

describe("updateT3CodeApp", () => {
  test(
    "fails when T3 Code's server closes the connection before the commit is sent",
    liveEffect(() =>
      Effect.gen(function* () {
        const testCase = yield* setUp({
          onPrepare: (socket) => {
            for (const message of offered) {
              socket.send(message);
            }

            socket.close();
          },
        });

        const error = yield* testCase.update(Effect.sleep(Duration.millis(300))).pipe(Effect.flip);

        assert.equal(
          error.message,
          "T3 Code's server closed the connection before the update was ready.",
        );
        assert.deepEqual(tags(testCase.received), ["server.updateServerWithProgress"]);
        assert.equal(testCase.revocations().length, 1);
      }),
    ),
  );

  test(
    "stops waiting for a WebSocket handshake that never finishes",
    liveEffect(() =>
      Effect.gen(function* () {
        const testCase = yield* setUp({ stallHandshake: true });
        const error = yield* testCase.update().pipe(Effect.flip);

        assert.equal(
          error.message,
          "Couldn't connect to T3 Code's server: it didn't answer within 30 seconds.",
        );
        assert.equal(testCase.revocations().length, 1);
      }),
    ),
  );

  test(
    "revokes its session when it's interrupted while T3 Code prepares the update",
    liveEffect(() =>
      Effect.gen(function* () {
        const testCase = yield* setUp({});
        const running = yield* Effect.forkChild(testCase.update());

        yield* Effect.sleep(Duration.millis(50)).pipe(
          Effect.repeat({ until: () => tags(testCase.received).length > 0 }),
        );
        yield* Fiber.interrupt(running);

        assert.equal(testCase.revocations().length, 1);
      }),
    ),
  );
});
