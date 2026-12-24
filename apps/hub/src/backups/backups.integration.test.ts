import { NodeHttpClient } from "@effect/platform-node";
import { DateTime, Effect, Option, Stream } from "effect";
import { assert, test } from "ubqtest";

import { BackupField, type BackupInput } from "@fleetfrog/protocol/domain/backup";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { recordedEntries } from "../activity/testAuditLog.ts";
import { installation } from "../client/testInstallation.ts";
import { openBucket } from "./bucket.ts";
import { testStorage } from "./testStorage.ts";

const setup = Effect.gen(function* () {
  const hub = yield* installation;
  const { location, keys, unfinishedUploads } = yield* testStorage();
  const { endpoint, region, bucket, accessKeyId, secretAccessKey } = location;
  const headers = { cookie: yield* hub.signIn("owner") };

  const settings = {
    endpoint,
    region,
    bucket,
    folder: "garden",
    accessKeyId,
    secretAccessKey,
    hour: 3,
    timeZone: "Australia/Brisbane",
    keep: 7,
  };

  const status = hub.dashboard
    .WatchBackups(undefined, { headers })
    .pipe(Stream.runHead, Effect.map(Option.getOrThrow));

  const save = (changes: Partial<BackupInput> = {}) =>
    hub.dashboard.SetBackups({ settings: { ...settings, ...changes } }, { headers });

  return { ...hub, headers, settings, location, keys, unfinishedUploads, status, save };
});

test(
  "the secret stays on the hub, and is needed again when it would go somewhere new",
  liveEffect(() =>
    Effect.gen(function* () {
      const { dashboard, headers, settings, save, status, sql } = yield* setup;
      const { secretAccessKey, ...shown } = settings;
      yield* save();
      assert.deepEqual((yield* status).settings, shown);

      yield* save({ secretAccessKey: null, keep: 3 });
      assert.deepEqual((yield* status).settings, { ...shown, keep: 3 });

      const elsewhere = yield* save({
        secretAccessKey: null,
        endpoint: "http://127.0.0.1:1",
      }).pipe(Effect.flip);

      assert.equal(elsewhere._tag, "BucketRejected");
      assert.match(String(elsewhere), /Enter the secret access key again/);

      const wrong = yield* save({ secretAccessKey: "guess" }).pipe(Effect.flip);
      assert.equal(wrong._tag, "BucketRejected");
      assert.deepEqual((yield* status).settings, { ...shown, keep: 3 });

      yield* dashboard.TurnOffBackups(undefined, { headers });
      assert.equal((yield* status).settings, null);

      const entries = yield* recordedEntries(sql, ["Settings"]);
      assert.deepEqual(
        entries.map(({ event }) => event),
        [
          { _tag: "BackupSettingsChanged", fields: BackupField.literals },
          { _tag: "BackupSettingsChanged", fields: ["keep"] },
          { _tag: "BackupsTurnedOff" },
        ],
      );
      assert(!JSON.stringify(entries).includes(secretAccessKey));
    }),
  ),
);

test(
  "only an admin can see or change where backups go",
  liveEffect(() =>
    Effect.gen(function* () {
      const { dashboard, signIn, settings } = yield* setup;
      const headers = { cookie: yield* signIn("visitor", "user") };

      for (const refused of [
        dashboard.WatchBackups(undefined, { headers }).pipe(Stream.runHead),
        dashboard.SetBackups({ settings }, { headers }),
        dashboard.TurnOffBackups(undefined, { headers }),
        dashboard.BackUpNow(undefined, { headers }),
      ]) {
        assert.equal((yield* Effect.flip(refused))._tag, "Forbidden");
      }
    }),
  ),
);

test(
  "a hub that was killed during a backup removes what it had uploaded and says so",
  liveEffect(() =>
    Effect.gen(function* () {
      const { backups, location, keys, unfinishedUploads, save, status, sql } = yield* setup;
      yield* save();

      const key = "garden/interrupted.tar";
      yield* openBucket(location)
        .upload({
          key,
          content: Stream.make(new Uint8Array(20_000_000)).pipe(
            Stream.concat(Stream.fail("killed")),
          ),
          expectedBytes: 20_000_000,
          onSent: () => Effect.void,
        })
        .pipe(Effect.flip, Effect.provide(NodeHttpClient.layerNodeHttp));
      yield* sql`insert into backup_runs ${sql.insert({
        key,
        started_at: DateTime.toDateUtc(yield* DateTime.now),
      })}`;
      assert.equal(yield* unfinishedUploads, 1);

      yield* Effect.forkScoped(backups.keepBackingUp);

      const { failed, next } = yield* status.pipe(
        Effect.repeat({ until: (now) => now.next !== null }),
      );

      assert.match(failed, { reason: "The backup was interrupted before it finished." });
      assert(failed && next);
      assert.equal(DateTime.toEpochMillis(next) - DateTime.toEpochMillis(failed.at), 3_600_000);
      assert.equal(yield* unfinishedUploads, 0);
      assert.deepEqual(yield* keys, []);
    }),
  ),
);
