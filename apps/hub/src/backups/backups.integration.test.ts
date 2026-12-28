import { NodeHttpClient, NodeServices } from "@effect/platform-node";
import {
  DateTime,
  Deferred,
  Effect,
  Fiber,
  FileSystem,
  Layer,
  Option,
  Predicate,
  Stream,
} from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { BackupField, type BackupInput } from "@fleetfrog/protocol/domain/backup";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { recordedEntries } from "../activity/testAuditLog.ts";
import { installation } from "../client/testInstallation.ts";
import { TestDatabase } from "../persistence/testDatabase.ts";
import { testHubConfig } from "../testHubConfig.ts";
import { ageKeyIn, createAgeKey } from "./ageFiles.ts";
import { BackupEncryption } from "./backupEncryption.ts";
import { openBucket } from "./bucket.ts";
import { prepareBackupFolder } from "./testBackupFolder.ts";
import { testStorage, unreliableRoute } from "./testStorage.ts";

const setup = Effect.gen(function* () {
  const hub = yield* installation;
  const { location, keys, unfinishedUploads } = yield* testStorage();
  const { region, bucket, accessKeyId, secretAccessKey } = location;
  const { endpoint, holdNextRequest } = yield* unreliableRoute(location.endpoint);
  const headers = { cookie: yield* hub.signIn("owner") };

  const settings = {
    endpoint,
    region,
    bucket,
    folder: "garden",
    accessKeyId,
    secretAccessKey,
    every: "day",
    hour: 3,
    timeZone: "Australia/Brisbane",
    keep: 7,
    keepDaily: 0,
    keepWeekly: 4,
    keepMonthly: 6,
    keepYearly: 0,
  } as const;

  const status = hub.dashboard
    .WatchBackups(undefined, { headers })
    .pipe(Stream.runHead, Effect.map(Option.getOrThrow));

  const save = (changes: Partial<BackupInput> = {}) =>
    hub.dashboard.SetBackups({ settings: { ...settings, ...changes } }, { headers });

  return {
    ...hub,
    headers,
    settings,
    location,
    keys,
    unfinishedUploads,
    holdNextRequest,
    status,
    save,
  };
});

test(
  "reconnecting a bucket starts from the schedule saved before turning it off",
  liveEffect(() =>
    Effect.gen(function* () {
      const { dashboard, headers, settings, save, status } = yield* setup;
      yield* save({ keep: 30, hour: 9 });
      yield* dashboard.TurnOffBackups(undefined, { headers });
      const off = yield* status;
      assert.equal(off.settings, null);
      yield* dashboard.SetBackups({ settings, preserveSchedule: true }, { headers });
      assert.match((yield* status).settings, { keep: 30, hour: 9 });
      assert.match(off.savedPolicy, { keep: 30, hour: 9 });
    }),
  ),
);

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
  "turning backups off while other settings are being checked keeps them off",
  liveEffect(() =>
    Effect.gen(function* () {
      const { dashboard, headers, holdNextRequest, save, status } = yield* setup;
      yield* save();

      const held = yield* Effect.forkChild(holdNextRequest, { startImmediately: true });
      const saving = yield* Effect.forkChild(Effect.flip(save({ secretAccessKey: null, keep: 3 })));
      const forward = yield* Fiber.join(held);
      yield* dashboard.TurnOffBackups(undefined, { headers });
      forward();

      assert.equal((yield* Fiber.join(saving))._tag, "BucketRejected");
      assert.equal((yield* status).settings, null);
    }),
  ),
);

test(
  "a pending bucket check cannot roll back newer folder retention",
  { skip: process.platform !== "linux" && "Requires Linux mount information." },
  liveEffect(() =>
    Effect.gen(function* () {
      const { dashboard, headers, backupFolder, holdNextRequest, save, status, settings } =
        yield* setup;

      yield* prepareBackupFolder(backupFolder);
      const drive = yield* dashboard.InspectBackupFolder(undefined, { headers });

      const policy = {
        every: "day",
        hour: 3,
        timeZone: "Australia/Brisbane",
        keep: 7,
        keepDaily: 0,
        keepWeekly: 4,
        keepMonthly: 6,
        keepYearly: 0,
      } as const;

      yield* dashboard.SetBackupFolder({ drive, policy }, { headers });
      const held = yield* Effect.forkChild(holdNextRequest, { startImmediately: true });
      const saving = yield* Effect.forkChild(Effect.flip(save()));
      const forward = yield* Fiber.join(held);
      yield* dashboard.SetBackupSchedule({ policy: { ...policy, keep: 30 } }, { headers });
      forward();
      assert.equal((yield* Fiber.join(saving))._tag, "BucketRejected");
      assert.equal((yield* status).mounted?.policy.keep, 30);
      assert.equal((yield* status).settings, null);

      yield* dashboard.SetBackupFolder({ drive, policy }, { headers });
      assert.equal((yield* status).mounted?.policy.keep, 30);

      yield* dashboard.SetBackups({ settings, preserveSchedule: true }, { headers });
      const after = yield* status;
      assert.equal(after.settings?.keep, 30);
      assert.equal(after.mounted?.policy.keep, 30);
    }).pipe(Effect.provide(NodeServices.layer)),
  ),
);

for (const [stage, mayHaveUpload] of [
  ["it", false],
  ["the cleanup before it", true],
] as const) {
  test(
    `a backup that someone asked for starts again when the settings change during ${stage}`,
    liveEffect(() =>
      Effect.gen(function* () {
        const { backups, dashboard, headers, holdNextRequest, save, sql, status } = yield* setup;
        yield* save();
        yield* sql`insert into backup_runs ${sql.insert({
          key: "garden/today.tar",
          started_at: DateTime.toDateUtc(yield* DateTime.now),
          ended_at: DateTime.toDateUtc(yield* DateTime.now),
          bytes: 1,
        })}`;
        yield* Effect.forkScoped(backups.keepBackingUp);
        yield* status.pipe(Effect.repeat({ until: ({ next }) => next !== null }));

        yield* sql`update backup_runs set may_have_upload=${mayHaveUpload}`;

        const held = yield* Effect.forkChild(holdNextRequest, { startImmediately: true });
        yield* dashboard.BackUpNow(undefined, { headers });
        yield* Fiber.join(held);
        yield* save({ keep: 3 });

        const { finished } = yield* status.pipe(
          Effect.repeat({ until: ({ failed }) => failed !== null }),
        );

        assert.equal(finished?.bytes, 1);
      }),
    ),
  );
}

test(
  "only an admin can see or change where backups go",
  liveEffect(() =>
    Effect.gen(function* () {
      const { dashboard, signIn, settings } = yield* setup;
      const headers = { cookie: yield* signIn("visitor", "user") };

      for (const refusal of [
        Effect.flip(dashboard.WatchBackups(undefined, { headers }).pipe(Stream.runHead)),
        Effect.flip(dashboard.SetBackups({ settings }, { headers })),
        Effect.flip(dashboard.TurnOffBackups(undefined, { headers })),
        Effect.flip(dashboard.BackUpNow(undefined, { headers })),
        Effect.flip(dashboard.ShowBackupKey(undefined, { headers })),
        Effect.flip(dashboard.SetBackupEncryption({ recipient: null }, { headers })),
      ]) {
        assert.equal((yield* refusal)._tag, "Forbidden");
      }
    }),
  ),
);

test(
  "a hub that was killed during a backup removes what it had uploaded and tells only admins",
  liveEffect(() =>
    Effect.gen(function* () {
      const {
        backups,
        dashboard,
        headers,
        location,
        keys,
        unfinishedUploads,
        save,
        signIn,
        status,
        sql,
      } = yield* setup;

      const halfADayFromNow = DateTime.add(yield* DateTime.now, { hours: 12 });
      yield* save({ hour: DateTime.getPartUtc(halfADayFromNow, "hour"), timeZone: "UTC" });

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

      const watching = yield* Deferred.make<void>();

      const shownOnAnOpenPage = yield* dashboard.WatchFleet(undefined, { headers }).pipe(
        Stream.map(({ failedBackup }) => failedBackup),
        Stream.tap(() => Deferred.succeed(watching, undefined)),
        Stream.filter(Predicate.isNotNull),
        Stream.runHead,
        Effect.forkChild,
      );

      yield* Deferred.await(watching);
      yield* Effect.forkScoped(backups.keepBackingUp);

      const { failed, next } = yield* status.pipe(
        Effect.repeat({ until: (now) => now.next !== null }),
      );

      assert.match(failed, { reason: "The backup was interrupted before it finished." });
      assert(failed && next);
      assert.equal(DateTime.toEpochMillis(next) - DateTime.toEpochMillis(failed.at), 3_600_000);
      assert.equal(yield* unfinishedUploads, 0);
      assert.deepEqual(yield* keys, []);

      assert.deepEqual(yield* Fiber.join(shownOnAnOpenPage), Option.some(failed));

      const [visitor] = yield* dashboard
        .WatchFleet(undefined, { headers: { cookie: yield* signIn("visitor", "user") } })
        .pipe(Stream.take(1), Stream.runCollect);

      assert.equal(visitor?.failedBackup, null);
    }),
  ),
);

test(
  "a backup that was starting when encryption was turned on starts again encrypted",
  liveEffect(() =>
    Effect.gen(function* () {
      const { backups, dashboard, headers, holdNextRequest, save, sql, status } = yield* setup;
      const { recipient } = yield* dashboard.ShowBackupKey(undefined, { headers });
      yield* save();

      const held = yield* Effect.forkChild(holdNextRequest, { startImmediately: true });
      yield* Effect.forkScoped(backups.keepBackingUp);
      const forward = yield* Fiber.join(held);
      yield* status.pipe(Effect.repeat({ until: ({ encrypted }) => !encrypted }));
      yield* dashboard.SetBackupEncryption({ recipient }, { headers });
      forward();

      yield* status.pipe(Effect.repeat({ until: ({ failed }) => failed !== null }));
      const runs = yield* sql`select key from backup_runs`;
      assert.match(runs, [{ key: /\.tar\.age$/u }]);
    }),
  ),
);

test(
  "turning encryption on keeps the key an admin was shown, and never puts it in a backup",
  liveEffect(() =>
    Effect.gen(function* () {
      const { dashboard, headers, status, sql } = yield* setup;
      const showKey = dashboard.ShowBackupKey(undefined, { headers });
      const [shown, toSomeoneElse] = yield* Effect.all([showKey, showKey], { concurrency: 2 });
      assert.equal(shown.secret, toSomeoneElse.secret);
      assert.equal((yield* status).encrypted, false);

      const { recipient: neverShown } = yield* createAgeKey;
      const replaced = dashboard.SetBackupEncryption({ recipient: neverShown }, { headers });
      assert.equal((yield* Effect.flip(replaced))._tag, "BackupKeyLost");
      assert.equal((yield* status).encrypted, false);

      yield* dashboard.SetBackupEncryption({ recipient: shown.recipient }, { headers });
      assert.equal((yield* status).encrypted, true);
      assert.equal((yield* showKey).secret, shown.secret);

      const [settings] = yield* sql`select backup_recipient as recipient from settings`;
      const key = yield* ageKeyIn(shown.secret).pipe(Effect.flatMap(Effect.fromOption));
      assert.equal(settings?.recipient, key.recipient);
      assert.notEqual(key.recipient, key.secret);

      yield* dashboard.SetBackupEncryption({ recipient: null }, { headers });
      assert.equal((yield* status).encrypted, false);
      assert.equal((yield* showKey).secret, shown.secret);

      const entries = yield* recordedEntries(sql, ["Settings"]);
      assert.deepEqual(
        entries.map(({ event }) => event),
        [
          { _tag: "BackupKeyShown" },
          { _tag: "BackupKeyShown" },
          { _tag: "BackupEncryptionChanged", encrypted: true },
          { _tag: "BackupKeyShown" },
          { _tag: "BackupEncryptionChanged", encrypted: false },
          { _tag: "BackupKeyShown" },
        ],
      );
      assert(!JSON.stringify(entries).includes(shown.secret));
    }),
  ),
);

test(
  "a hub that lost its key says so instead of replacing the key to its backups",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const fs = yield* FileSystem.FileSystem;
      const { recipient } = yield* createAgeKey;
      yield* sql`insert into settings ${sql.insert({ id: 1, backup_recipient: recipient })}`;

      const lost = yield* BackupEncryption.use(({ key }) => Effect.flip(key)).pipe(
        Effect.provide(
          BackupEncryption.layer.pipe(
            Layer.provide(testHubConfig({ dataDirectory: yield* fs.makeTempDirectoryScoped() })),
          ),
        ),
      );

      assert.equal(lost._tag, "BackupKeyLost");
    }).pipe(Effect.scoped, Effect.provide([TestDatabase, NodeServices.layer])),
  ),
);
