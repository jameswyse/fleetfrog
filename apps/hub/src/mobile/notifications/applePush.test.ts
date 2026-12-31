import { generateKeyPairSync, randomUUID, verify } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http2";

import { Effect, Predicate } from "effect";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { applePush } from "./applePush.ts";
import { approvalMessage } from "./messages.ts";

test(
  "APNs signs the request, reuses the provider token and recognises an expired destination",
  liveEffect(() =>
    Effect.gen(function* () {
      const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });

      const device = {
        route: randomUUID(),
        token: "bb".repeat(32),
        environment: "sandbox",
      } as const;

      const delivery = { collapseId: randomUUID(), expiration: 1_800_000_000 };
      const auth: string[] = [];
      const received: string[] = [];

      const listen = Effect.fnUntraced(function* (
        status: number | "refuse" | "drop",
        reason?: string,
      ) {
        const server = createServer((request, response) => {
          assert.equal(request.headers["apns-expiration"], String(delivery.expiration));
          assert.equal(request.headers["apns-collapse-id"], delivery.collapseId);
          auth.push(request.headers.authorization ?? "");
          received.push(
            request.url,
            String(request.headers["apns-topic"]),
            String(request.headers["apns-push-type"]),
          );
          let data = "";
          request.setEncoding("utf8");
          request.on("data", (chunk: string) => {
            data += chunk;
          });
          request.on("end", () => {
            received.push(data);

            if (status === "drop" || status === "refuse") {
              request.stream.session?.destroy();

              return;
            }

            response.writeHead(status);
            response.end(reason ? JSON.stringify({ reason }) : "");
          });
        });

        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            server.close();
          }),
        );
        server.listen(0, "127.0.0.1");
        yield* Effect.promise(() => once(server, "listening"));
        const address = server.address();
        assert(address && !Predicate.isString(address));

        if (status === "refuse") {
          yield* Effect.promise(() => {
            const closing = once(server, "close");
            server.close();

            return closing;
          });
        }

        return `http://127.0.0.1:${address.port}`;
      });

      const send = yield* applePush(privateKey, "TEST", "TEAM", {
        sandbox: yield* listen(200),
        production: yield* listen(410),
      });

      assert.equal(yield* send(device, approvalMessage, delivery), "accepted");
      assert.equal(
        yield* send({ ...device, environment: "production" }, approvalMessage, delivery),
        "gone",
      );

      const reject = yield* applePush(privateKey, "TEST", "TEAM", {
        sandbox: yield* listen(400, "BadDeviceToken"),
        production: yield* listen(503, "ServiceUnavailable"),
      });

      assert.equal(yield* reject(device, approvalMessage, delivery), "gone");
      assert.equal(
        yield* reject({ ...device, environment: "production" }, approvalMessage, delivery),
        "failed",
      );

      const interrupted = yield* applePush(privateKey, "TEST", "TEAM", {
        production: yield* listen("drop"),
        sandbox: yield* listen("refuse"),
      });

      assert.equal(yield* interrupted(device, approvalMessage, delivery), "failed");
      assert.equal(
        yield* interrupted({ ...device, environment: "production" }, approvalMessage, delivery),
        "unknown",
      );
      assert.equal(auth.length, 5);
      assert.equal(auth[0], auth[1]);
      const [header, claims, signature] = (auth[0] ?? "").replace(/^bearer /u, "").split(".");
      assert(header && claims && signature);
      assert.deepEqual(JSON.parse(Buffer.from(header, "base64url").toString()), {
        alg: "ES256",
        kid: "TEST",
      });
      assert.match(JSON.parse(Buffer.from(claims, "base64url").toString()), { iss: "TEAM" });
      assert(
        verify(
          "sha256",
          Buffer.from(header + "." + claims),
          { key: publicKey, dsaEncoding: "ieee-p1363" },
          Buffer.from(signature, "base64url"),
        ),
      );
      assert.deepEqual(received.slice(0, 3), [
        "/3/device/" + device.token,
        "dev.fleetfrog.app",
        "alert",
      ]);
      const payload: unknown = JSON.parse(received[3] ?? "");
      assert.deepEqual(payload, {
        aps: {
          alert: { title: "FleetFrog", body: "A request is waiting for your review." },
          "thread-id": device.route + "-approvals",
        },
        route: device.route,
        topic: "approvals",
      });
    }),
  ),
);
