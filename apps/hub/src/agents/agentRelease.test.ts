import { DateTime, Effect, SubscriptionRef } from "effect";
import { FetchHttpClient } from "effect/http";
import { TestClock } from "effect/testing";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { demoMachines } from "../demo/demoFleetData.ts";
import { machineInfo } from "../demo/demoWorld.ts";
import { checkedRelease, waitingForRelease, watchAgentRelease } from "./agentRelease.ts";

const binaries = [
  "fleetfrog-linux-x86_64",
  "fleetfrog-linux-aarch64",
  "fleetfrog-macos-aarch64",
  "fleetfrog-windows-x86_64.exe",
  "fleetfrog-windows-aarch64.exe",
];

const checksums = ["SHA256SUMS", "SHA256SUMS.sig"];
const legacyVersion = "1.6.0";

const published = (names: string[], version = legacyVersion) =>
  Response.json({
    tag_name: `v${version}`,
    draft: false,
    assets: names.map((name) => ({ name, state: "uploaded", size: 1 })),
  });

test(
  "2.0 waits for both signatures even when the binaries have been uploaded",
  testEffect(() =>
    Effect.gen(function* () {
      const version = "2.0.0";
      const [spec] = demoMachines;
      assert(spec);
      const agent = machineInfo(spec, DateTime.makeUnsafe(0), legacyVersion);
      let response = new Response(null, { status: 404 });

      const release = yield* watchAgentRelease(version, true).pipe(
        Effect.provideService(FetchHttpClient.Fetch, () => Promise.resolve(response)),
      );

      assert.equal(waitingForRelease(yield* checkedRelease(release), agent), true);
      response = published([...checksums, ...binaries], version);
      yield* TestClock.adjust("2 minutes");
      assert.equal(waitingForRelease(yield* SubscriptionRef.get(release), agent), true);
      response = published([...checksums, ...binaries, "SHA256SUMS.ml-dsa-87.sig"], version);
      yield* TestClock.adjust("2 minutes");
      assert.equal(waitingForRelease(yield* SubscriptionRef.get(release), agent), false);
    }),
  ),
);

test(
  "a 1.6 release requires the checksums, one signature and the agent's own binary",
  testEffect(() =>
    Effect.gen(function* () {
      const [spec] = demoMachines;
      assert(spec);

      const linux = (architecture: string) =>
        machineInfo({ ...spec, platform: "linux", architecture }, DateTime.makeUnsafe(0), "1.0.0");

      const windows = (architecture: string) => ({
        ...linux(architecture),
        platform: "windows" as const,
      });

      const intel = linux("x64");
      const arm = linux("arm64");
      const mac = machineInfo(spec, DateTime.makeUnsafe(0), "1.5.0");
      let files = [...binaries, "SHA256SUMS"];

      const release = yield* watchAgentRelease(legacyVersion, true).pipe(
        Effect.provideService(FetchHttpClient.Fetch, () => Promise.resolve(published(files))),
      );

      yield* TestClock.adjust("1 second");
      assert.equal(waitingForRelease(yield* SubscriptionRef.get(release), intel), true);
      files = [...checksums, "fleetfrog-linux-x86_64"];
      yield* TestClock.adjust("2 minutes");
      const partial = yield* SubscriptionRef.get(release);
      assert.equal(waitingForRelease(partial, intel), false);
      assert.equal(waitingForRelease(partial, arm), true);
      assert.equal(waitingForRelease(partial, mac), true);
      assert.equal(waitingForRelease(partial, { ...intel, system: null }), true);

      files = [...checksums, "fleetfrog-linux-x86_64", "fleetfrog-windows-x86_64.exe"];
      yield* TestClock.adjust("2 minutes");
      const withWindows = yield* SubscriptionRef.get(release);
      assert.equal(waitingForRelease(partial, windows("x64")), true);
      assert.equal(waitingForRelease(withWindows, windows("x64")), false);
      assert.equal(waitingForRelease(withWindows, windows("arm64")), true);

      files = [...checksums, ...binaries];
      yield* TestClock.adjust("2 minutes");
      assert.equal(yield* SubscriptionRef.get(release), null);
    }),
  ),
);

test(
  "a disabled check or an unreachable GitHub leaves agents free to update",
  testEffect(() =>
    Effect.gen(function* () {
      let requests = 0;

      const check = (enabled: boolean, response: () => Promise<Response>) =>
        watchAgentRelease(legacyVersion, enabled).pipe(
          Effect.provideService(FetchHttpClient.Fetch, () => {
            requests++;

            return response();
          }),
        );

      const disabled = yield* check(false, () =>
        Promise.resolve(new Response(null, { status: 404 })),
      );

      const limited = yield* check(true, () =>
        Promise.resolve(new Response(null, { status: 403 })),
      );

      const slow = yield* check(true, () => new Promise(() => {}));
      const offline = yield* check(true, () => Promise.reject(new TypeError("fetch failed")));

      yield* TestClock.adjust("6 seconds");
      assert.equal(yield* SubscriptionRef.get(disabled), null);
      assert.equal(yield* SubscriptionRef.get(limited), "unknown");
      assert.equal(yield* SubscriptionRef.get(slow), "unknown");
      assert.equal(yield* SubscriptionRef.get(offline), "unknown");
      assert.equal(requests, 3);
    }),
  ),
);

test(
  "a single GitHub error keeps the last missing release, and checks continue after an outage",
  testEffect(() =>
    Effect.gen(function* () {
      let status = 404;

      const release = yield* watchAgentRelease(legacyVersion, true).pipe(
        Effect.provideService(FetchHttpClient.Fetch, () =>
          Promise.resolve(
            status === 200
              ? published([...checksums, ...binaries])
              : new Response(null, { status }),
          ),
        ),
      );

      yield* TestClock.adjust("1 second");
      assert.deepEqual(yield* SubscriptionRef.get(release), new Set());
      status = 502;
      yield* TestClock.adjust("2 minutes");
      assert.deepEqual(yield* SubscriptionRef.get(release), new Set());
      status = 404;
      yield* TestClock.adjust("2 minutes");
      assert.deepEqual(yield* SubscriptionRef.get(release), new Set());
      status = 403;
      yield* TestClock.adjust("4 minutes");
      assert.equal(yield* SubscriptionRef.get(release), "unknown");
      status = 200;
      yield* TestClock.adjust("2 minutes");
      assert.equal(yield* SubscriptionRef.get(release), null);
    }),
  ),
);
