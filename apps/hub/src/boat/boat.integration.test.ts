import { Effect, Option, Stream } from "effect";
import { FetchHttpClient } from "effect/http";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { recordedEntries } from "../activity/testAuditLog.ts";
import { installationWithMachine } from "../client/testInstallation.ts";
import { testBoat } from "./testBoat.ts";

const key = "boat_seed";

const boat = () =>
  testBoat(key, [{ name: "greenhouse", awakeSince: "2026-12-05T08:00:00Z", dollars: 1.5 }]);

const setUp = Effect.gen(function* () {
  const hub = yield* installationWithMachine;
  yield* Effect.forkScoped(hub.keepReadingBoat);
  const admin = { headers: { cookie: yield* hub.signIn("owner") } };
  const user = { headers: { cookie: yield* hub.signIn("visitor", "user") } };

  return { ...hub, admin, user };
});

test(
  "an admin sees the awake sandboxes, and nobody gets the key or Boat's private links",
  liveEffect(() => {
    const { fetch } = boat();

    return Effect.gen(function* () {
      const { admin, dashboard, sql } = yield* setUp;
      yield* dashboard.ConnectBoat({ key }, admin);
      yield* Effect.forkScoped(Stream.runDrain(dashboard.StayPresent(undefined, admin)));

      const status = yield* dashboard.WatchBoat(undefined, admin).pipe(
        Stream.filter((current) => current !== null && current.reading !== null),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );

      assert.deepEqual(
        status?.reading?.awake.map(({ name }) => name),
        ["greenhouse"],
      );

      yield* dashboard.DisconnectBoat(undefined, admin);
      const entries = yield* recordedEntries(sql, ["Settings"]);

      assert.deepEqual(
        entries.map(({ event }) => event),
        [{ _tag: "BoatConnected" }, { _tag: "BoatDisconnected" }],
      );

      const shown = JSON.stringify([status, entries]);
      assert(!shown.includes(key));
      assert(!shown.includes("desktop-secret"));
    }).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
  }),
);

test(
  "a key that can't read both the sandboxes and their cost isn't saved",
  liveEffect(() => {
    const { fetch, refuseWith } = boat();

    return Effect.gen(function* () {
      const { admin, dashboard } = yield* setUp;
      const wrong = yield* Effect.flip(dashboard.ConnectBoat({ key: "boat_weed" }, admin));
      assert.equal(wrong._tag, "BoatRejected");
      assert(!String(wrong).includes("boat_weed"));

      refuseWith(403, "api_key_expired");
      const expired = yield* Effect.flip(dashboard.ConnectBoat({ key }, admin));
      assert.match(expired.message, /expired/);

      refuseWith(403, "api_key_action_forbidden", "/api/v1/sandboxes/costs");
      const narrow = yield* Effect.flip(dashboard.ConnectBoat({ key }, admin));
      assert.match(narrow.message, /sandbox\.read/);

      const status = yield* dashboard
        .WatchBoat(undefined, admin)
        .pipe(Stream.runHead, Effect.map(Option.getOrThrow));

      assert.equal(status, null);
    }).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
  }),
);

test(
  "someone who isn't an admin can't see, connect or disconnect Boat",
  liveEffect(() => {
    const { fetch } = boat();

    return Effect.gen(function* () {
      const { admin, user, dashboard } = yield* setUp;
      yield* dashboard.ConnectBoat({ key }, admin);

      for (const attempt of [
        dashboard.ConnectBoat({ key }, user),
        dashboard.DisconnectBoat(undefined, user),
        Stream.runHead(dashboard.WatchBoat(undefined, user)),
      ]) {
        assert.equal((yield* Effect.flip(attempt))._tag, "Forbidden");
      }
    }).pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
  }),
);
