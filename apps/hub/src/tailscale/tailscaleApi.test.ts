import { DateTime, Duration, Effect } from "effect";
import { FetchHttpClient } from "effect/http";
import { TestClock } from "effect/testing";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { deviceReader } from "./tailscaleApi.ts";
import { clientSecret, testDevice, testTailscale } from "./testTailscale.ts";

const askForToken = "POST /oauth/token";
const askForDevices = "GET /tailnet/-/devices";

const readerOf = (tailscale: ReturnType<typeof testTailscale>) =>
  deviceReader.pipe(
    Effect.map(
      (read) => () =>
        read(clientSecret).pipe(Effect.provideService(FetchHttpClient.Fetch, tailscale.fetch)),
    ),
  );

test(
  "a device keeps what Tailscale says about it, whichever fields its answer leaves out",
  testEffect(() =>
    Effect.gen(function* () {
      const read = yield* readerOf(
        testTailscale([
          testDevice("greenhouse", { updateAvailable: true }),
          testDevice("shed", {
            connectedToControl: false,
            keyExpiryDisabled: true,
            clientVersion: "",
          }),
          testDevice("cellar", { authorized: false, expires: "0001-01-01T00:00:00Z" }),
          { nodeId: "nbareCNTRL", name: "bare" },
        ]),
      );

      const online = { _tag: "Online" } as const;

      const lastSeen = {
        _tag: "Offline",
        lastSeenAt: DateTime.makeUnsafe("2026-12-05T09:29:00Z"),
      } as const;

      assert.deepEqual(
        (yield* read()).map(({ name, version, updateAvailable, connection, keyExpiresAt }) => ({
          name,
          version,
          updateAvailable,
          connection,
          keyExpiresAt: keyExpiresAt && DateTime.formatIso(keyExpiresAt),
        })),
        [
          {
            name: "greenhouse.tail1234.ts.net",
            version: "1.98.2",
            updateAvailable: true,
            connection: online,
            keyExpiresAt: "2027-05-01T00:00:00.000Z",
          },
          {
            name: "shed.tail1234.ts.net",
            version: null,
            updateAvailable: false,
            connection: lastSeen,
            keyExpiresAt: null,
          },
          {
            name: "cellar.tail1234.ts.net",
            version: "1.98.2",
            updateAvailable: false,
            connection: lastSeen,
            keyExpiresAt: null,
          },
          {
            name: "bare",
            version: null,
            updateAvailable: false,
            connection: { _tag: "Offline", lastSeenAt: null },
            keyExpiresAt: null,
          },
        ],
      );
    }),
  ),
);

test(
  "a token that can only read devices is reused until shortly before it expires",
  testEffect(() =>
    Effect.gen(function* () {
      const tailscale = testTailscale([]);
      const read = yield* readerOf(tailscale);

      yield* read();
      yield* TestClock.adjust(Duration.minutes(50));
      yield* read();
      assert.deepEqual(tailscale.requests, [askForToken, askForDevices, askForDevices]);

      yield* TestClock.adjust(Duration.minutes(9));
      yield* read();
      assert.deepEqual(tailscale.requests.slice(3), [askForToken, askForDevices]);
      assert.deepEqual(tailscale.scopes, ["devices:core:read", "devices:core:read"]);
    }),
  ),
);

test(
  "a token revoked early is replaced once",
  testEffect(() =>
    Effect.gen(function* () {
      const tailscale = testTailscale([testDevice("greenhouse")]);
      const read = yield* readerOf(tailscale);

      yield* read();
      tailscale.forgetTokens();
      assert.equal((yield* read()).length, 1);

      tailscale.refuseWith(401, "/tailnet/-/devices");
      tailscale.requests.length = 0;
      assert.equal((yield* Effect.flip(read())).reason, "TokenRejected");
      assert.deepEqual(tailscale.requests, [askForDevices, askForToken, askForDevices]);
    }),
  ),
);

test(
  "a client that can't read devices is told apart from Tailscale being busy or unavailable",
  testEffect(() =>
    Effect.gen(function* () {
      const tailscale = testTailscale([]);
      const read = yield* readerOf(tailscale);

      tailscale.refuseWith(403, "/tailnet/-/devices");
      assert.equal((yield* Effect.flip(read())).reason, "TokenRejected");

      tailscale.refuseWith(429, "/tailnet/-/devices", { "retry-after": "90" });
      const busy = yield* Effect.flip(read());
      assert.deepEqual([busy.reason, Duration.toSeconds(busy.wait)], ["RateLimited", 90]);

      tailscale.refuseWith(503, "/oauth/token");
      yield* TestClock.adjust(Duration.hours(1));
      assert.equal((yield* Effect.flip(read())).reason, "Unavailable");
    }),
  ),
);
