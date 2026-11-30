import { createServer } from "node:net";

import { Deferred, Duration, Effect, Option } from "effect";
import { assert, describe, test } from "ubqtest";

import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { makeHubClient } from "./hubClient.ts";

import type { Server, Socket } from "node:net";

const silentServer = (accepted: Deferred.Deferred<void>, closed: Deferred.Deferred<void>) =>
  Effect.acquireRelease(
    Effect.callback<{ readonly server: Server; readonly sockets: Set<Socket> }>((resume) => {
      const sockets = new Set<Socket>();

      const server = createServer((socket) => {
        sockets.add(socket);
        socket.once("close", () => Deferred.doneUnsafe(closed, Effect.void));
        Deferred.doneUnsafe(accepted, Effect.void);
      });

      server.listen(0, "127.0.0.1", () => resume(Effect.succeed({ server, sockets })));
    }),
    ({ server, sockets }) =>
      Effect.sync(() => {
        for (const socket of sockets) {
          socket.destroy();
        }

        server.close();
      }),
  ).pipe(
    Effect.flatMap(({ server }) => {
      const address = server.address();

      return address instanceof Object
        ? Effect.succeed(address.port)
        : Effect.die(new Error("The test server is not listening on a TCP port."));
    }),
  );

describe("hub client", () => {
  test(
    "closes a connection that is still opening without an unhandled error",
    liveEffect(() =>
      Effect.gen(function* () {
        const accepted = yield* Deferred.make<void>();
        const closed = yield* Deferred.make<void>();
        const port = yield* silentServer(accepted, closed);

        yield* Effect.scoped(
          makeHubClient({
            agentUrl: `ws://127.0.0.1:${port}`,
            machineId: MachineId.make("00000000-0000-4000-8000-000000000001"),
            token: "test-token",
            certificatePem: null,
          }).pipe(Effect.andThen(Deferred.await(accepted))),
        );

        const serverSawClose = yield* Deferred.await(closed).pipe(
          Effect.timeoutOption(Duration.seconds(2)),
        );

        assert(Option.isSome(serverSawClose));
      }),
    ),
  );
});
