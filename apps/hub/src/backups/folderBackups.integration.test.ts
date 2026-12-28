import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import {
  Clock,
  Deferred,
  ConfigProvider,
  Config,
  Fiber,
  Effect,
  FileSystem,
  Option,
  Schedule,
  Schema,
  Stream,
} from "effect";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { installation } from "../client/testInstallation.ts";
import { certificateFolder } from "../pairing/agentCertificate.ts";
import { mountedFolder } from "./mountedFolder.ts";
import { prepareBackupFolder } from "./testBackupFolder.ts";

const policy = {
  every: "day",
  hour: 3,
  timeZone: "Australia/Brisbane",
  keep: 1,
  keepDaily: 0,
  keepWeekly: 0,
  keepMonthly: 0,
  keepYearly: 0,
} as const;

const clientTools = {
  skip:
    process.platform !== "linux"
      ? "Requires Linux mount information."
      : !/PostgreSQL\) (?:18|19)\./u.test(
          spawnSync("pg_dump", ["--version"], { encoding: "utf8" }).stdout,
        ) && "Requires PostgreSQL 18 client tools.",
};

const setup = Effect.fnUntraced(function* (keep: number) {
  const temporary = yield* Config.String("FLEETFROG_TEST_DATABASE_URL");

  const { dashboard, signIn, backups, backupFolder, sql } = yield* installation.pipe(
    Effect.provide(
      ConfigProvider.layer(
        ConfigProvider.fromUnknown({
          FLEETFROG_TEST_DATABASE_URL: temporary,
          FLEETFROG_DATABASE_URL: temporary,
        }),
      ),
    ),
  );

  const { directory, mounts } = backupFolder;
  const { fs, mount, volume } = yield* prepareBackupFolder(backupFolder);
  const headers = { cookie: yield* signIn("owner") };
  const { recipient } = yield* dashboard.ShowBackupKey(undefined, { headers });
  yield* dashboard.SetBackupEncryption({ recipient }, { headers });
  const drive = yield* dashboard.InspectBackupFolder(undefined, { headers });
  assert.equal(drive.volume, volume);
  yield* dashboard.SetBackupFolder({ drive, policy: { ...policy, keep } }, { headers });

  const status = dashboard.WatchBackups(undefined, { headers }).pipe(
    Stream.map((s) => s.mounted),
    Stream.filter((s) => s !== undefined),
  );

  const run = dashboard.BackUpToFolder(undefined, { headers });

  return { fs, mount, headers, backups, sql, directory, mounts, status, dashboard, run };
});

test(
  "reconnecting the only folder keeps the saved schedule and encrypted restore points",
  clientTools,
  liveEffect(() =>
    Effect.gen(function* () {
      const { fs, directory, dashboard, headers, backups, status } = yield* setup(30);
      yield* Effect.forkScoped(backups.keepBackingUp);

      const finished = status.pipe(
        Stream.filter((s) => !s.running && (s.failed !== null || s.finished !== null)),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );

      const first = yield* finished;
      assert(first.finished);
      const saved = yield* fs.readDirectory(directory);
      yield* dashboard.DisableBackupFolder(undefined, { headers });

      const off = yield* dashboard
        .WatchBackups(undefined, { headers })
        .pipe(Stream.runHead, Effect.map(Option.getOrThrow));

      assert.equal(off.mounted, undefined);
      assert.equal(off.encrypted, true);
      yield* dashboard.SetBackupFolder({ drive: first.drive, policy }, { headers });
      yield* status.pipe(
        Stream.filter((s) => s.running !== null),
        Stream.runHead,
      );
      const latest = yield* finished;
      assert.equal(latest.failed, null);
      const after = yield* fs.readDirectory(directory);
      assert.deepEqual(after.filter((file) => saved.includes(file)).toSorted(), saved.toSorted());
      assert.equal(after.filter((file) => file.endsWith(".age")).length, 2);
      assert.deepEqual(latest.policy, first.policy);
      assert.deepEqual(off.savedPolicy, first.policy);
    }).pipe(Effect.provide(NodeServices.layer), Effect.timeout("30 seconds")),
  ),
);

test(
  "disconnecting while the worker seals an archive removes the unfinished copy",
  { skip: process.platform !== "linux" && "Requires Linux mount information." },
  liveEffect(() =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped();
      const directory = path.join(root, "drive");
      const mounts = path.join(root, "mountinfo");
      const { mount } = yield* prepareBackupFolder({ directory, mounts });
      const drive = mountedFolder({ directory, mounts });
      const pin = yield* drive.inspect;
      const written = yield* Deferred.make<void>();

      const copy = yield* Effect.forkScoped(
        Effect.gen(function* () {
          const folder = yield* drive.connect(pin.identity);
          yield* folder.write(Stream.make(new Uint8Array(1024)), () =>
            Effect.gen(function* () {
              yield* fs.rename(mounts, mounts + ".saved");
              execFileSync("mkfifo", [mounts]);
              yield* Deferred.succeed(written, undefined);
            }).pipe(Effect.orDie),
          );
        }).pipe(Effect.scoped),
      );

      yield* Deferred.await(written);

      const stopping = yield* Effect.gen(function* () {
        const pipe = yield* fs.open(mounts, { flag: "w" });
        yield* fs.rename(mounts + ".saved", mounts);

        const interrupt = yield* Effect.forkChild(Fiber.interrupt(copy), {
          startImmediately: true,
        });

        yield* pipe.writeAll(new TextEncoder().encode(mount));

        return interrupt;
      }).pipe(Effect.scoped);

      yield* Fiber.join(stopping);
      assert.deepEqual(yield* fs.readDirectory(directory), [".fleetfrog-volume"]);
    }).pipe(Effect.provide(NodeServices.layer), Effect.timeout("10 seconds")),
  ),
);

test(
  "a slow dashboard sees the full byte count at verification without replaying every write",
  clientTools,
  liveEffect(() =>
    Effect.gen(function* () {
      const { fs, directory, status, backups } = yield* setup(1);
      const certificates = path.resolve(directory, "..", certificateFolder);
      yield* fs.makeDirectory(certificates, { recursive: true });
      const size = 8 * 1024 * 1024;
      yield* fs.writeFile(path.join(certificates, "payload"), new Uint8Array(size));

      const started = yield* Clock.currentTimeMillis;
      yield* Effect.forkScoped(backups.keepBackingUp);
      let updates = 0;
      let checked = 0;

      const result = yield* status.pipe(
        Stream.tap(({ running }) => {
          if (running?.checking) {
            checked = running.sent;
          } else if (running && running.sent > 0) {
            updates++;
          }

          return Effect.sleep("12 millis");
        }),
        Stream.filter((s) => s.finished !== null || s.failed !== null),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );

      assert(result.finished);
      assert(result.finished.bytes >= size);
      assert.equal(checked, result.finished.bytes);
      const elapsed = (yield* Clock.currentTimeMillis) - started;
      assert.lessThan(updates, 2 + elapsed / 250);
    }).pipe(Effect.provide(NodeServices.layer), Effect.timeout("30 seconds")),
  ),
);

test(
  "losing a key publishes no unchecked file and a schedule change restarts the interrupted copy",
  clientTools,
  liveEffect(() =>
    Effect.gen(function* () {
      const { fs, directory, status, backups, dashboard, headers, run } = yield* setup(1);
      const key = path.resolve(directory, "../backup-key");
      yield* fs.rename(key, key + ".lost");
      yield* Effect.forkScoped(backups.keepBackingUp);

      const failed = yield* status.pipe(
        Stream.filter((s) => s.failed !== null),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );

      assert.equal(failed.finished, null);
      assert.deepEqual(yield* fs.readDirectory(directory), [".fleetfrog-volume"]);
      yield* fs.rename(key + ".lost", key);
      yield* run;
      yield* status.pipe(
        Stream.filter((s) => s.running !== null),
        Stream.runHead,
      );
      yield* dashboard.SetBackupSchedule({ policy: { ...policy, hour: 4 } }, { headers });

      const after = yield* status.pipe(
        Stream.filter(
          (s) =>
            s.policy.hour === 4 &&
            !s.running &&
            (s.finished !== null || s.failed?.reason.includes("interrupted") === true),
        ),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );

      assert.equal(after.failed, null);
      assert(after.finished);
    }).pipe(Effect.provide(NodeServices.layer), Effect.timeout("30 seconds")),
  ),
);

test(
  "a schedule change while recording a published copy keeps its retention record",
  clientTools,
  liveEffect(() =>
    Effect.gen(function* () {
      const { directory, fs, dashboard, headers, status, backups, sql } = yield* setup(1);
      yield* Effect.forkScoped(backups.keepBackingUp);
      yield* status.pipe(
        Stream.filter((s) => s.running !== null),
        Stream.runHead,
      );

      const key = yield* sql.withTransaction(
        Effect.gen(function* () {
          const [run] =
            yield* sql`select key from folder_backups where ended_at is null for update`;

          const published = yield* Schema.decodeUnknownEffect(Schema.String)(run?.key);
          yield* fs
            .exists(path.join(directory, published))
            .pipe(Effect.repeat({ until: Boolean, schedule: Schedule.spaced("10 millis") }));
          yield* dashboard.SetBackupSchedule({ policy: { ...policy, hour: 4 } }, { headers });

          return published;
        }),
      );

      yield* status.pipe(
        Stream.filter((s) => s.policy.hour === 4 && !s.running && Boolean(s.finished || s.failed)),
        Stream.runHead,
      );
      assert.deepEqual(yield* sql`select key from folder_backups where stamp is not null`, [
        { key },
      ]);
    }).pipe(Effect.provide(NodeServices.layer), Effect.timeout("30 seconds")),
  ),
);

test(
  "a missing copy does not count towards retention and restarting without a mount shows a failure",
  clientTools,
  liveEffect(() =>
    Effect.gen(function* () {
      const { fs, directory, mounts, status, backups, run } = yield* setup(2);
      const loop = yield* Effect.forkScoped(backups.keepBackingUp);

      const current = Effect.gen(function* () {
        const done = yield* status.pipe(
          Stream.filter((s) => s.running === null && (s.finished !== null || s.failed !== null)),
          Stream.runHead,
          Effect.map(Option.getOrThrow),
        );

        assert.equal(done.failed, null);

        return (yield* fs.readDirectory(directory))
          .filter((file) => file.endsWith(".age"))
          .toSorted();
      });

      const before = yield* current;

      const another = Effect.gen(function* () {
        yield* run;
        yield* status.pipe(
          Stream.filter((s) => s.running !== null),
          Stream.runHead,
        );

        return yield* current;
      });

      const copies = yield* another;
      assert.equal(copies.length, 2);
      const newest = copies.at(-1);
      assert(newest);
      yield* fs.rename(path.join(directory, newest), path.join(directory, "moved"));
      const remaining = yield* another;
      assert.equal(remaining.length, 2);
      assert.equal(remaining[0], before[0]);
      yield* Fiber.interrupt(loop);
      yield* fs.writeFileString(mounts, "");
      yield* Effect.forkScoped(backups.keepBackingUp);

      const warning = yield* status.pipe(
        Stream.filter((s) => s.failed !== null),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );

      assert(warning.finished);
    }).pipe(Effect.provide(NodeServices.layer), Effect.timeout("30 seconds")),
  ),
);

test(
  "the hub verifies encrypted folder copies, prunes only recorded files and keeps the last success after disconnection",
  clientTools,
  liveEffect(() =>
    Effect.gen(function* () {
      const { fs, headers, backups, dashboard, sql, status, directory, mounts, mount } =
        yield* setup(1);

      yield* Effect.forkScoped(backups.keepBackingUp);

      const first = yield* status.pipe(
        Stream.filter((s) => Boolean(s.finished) || Boolean(s.failed)),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );

      assert.equal(first.failed, null);
      assert(first.checked);
      const saved = (yield* fs.readDirectory(directory)).find((name) => name.endsWith(".age"));
      assert(saved);
      assert.match(saved, /\.tar\.age$/u);
      const stray = saved.replace(/\d{8}T\d{9}/u, "20200101T010000000");
      yield* fs.writeFileString(path.join(directory, stray), "mine");
      yield* fs.writeFileString(mounts, mount.replace("test:/drive", "test:/other"));
      yield* dashboard.BackUpToFolder(undefined, { headers });

      const failed = yield* status.pipe(
        Stream.filter((s) => Boolean(s.failed)),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );

      assert.deepEqual(failed.finished, first.finished);
      assert(yield* fs.exists(path.join(directory, saved)));
      yield* fs.writeFileString(mounts, mount);
      yield* dashboard.BackUpToFolder(undefined, { headers });
      yield* status.pipe(
        Stream.filter((s) => !s.running && !s.failed && Boolean(s.finished)),
        Stream.runHead,
      );
      assert(!(yield* fs.exists(path.join(directory, saved))));
      assert.equal(yield* fs.readFileString(path.join(directory, stray)), "mine");
      assert.deepEqual(yield* sql`select key from backup_runs`, []);
      yield* dashboard.DisableBackupFolder(undefined, { headers });
      assert.equal((yield* fs.readDirectory(directory)).length, 3);
    }).pipe(Effect.provide(NodeServices.layer), Effect.timeout("30 seconds")),
  ),
);

test(
  "a missing mount, symlinked marker, changed volume or occupied name never receives an archive",
  { skip: process.platform !== "linux" && "Requires Linux mount information." },
  liveEffect(() =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped();
      const directory = path.join(root, "drive");
      const mounts = path.join(root, "mountinfo");
      const { mount, marker, volume } = yield* prepareBackupFolder({ directory, mounts });
      const open = () => mountedFolder({ directory, mounts }, 2000);
      const pin = yield* open().inspect;
      yield* fs.writeFileString(mounts, "");
      yield* Effect.flip(open().inspect);
      yield* fs.writeFileString(mounts, mount);
      yield* fs.rename(marker, marker + "-elsewhere");
      yield* fs.symlink(marker + "-elsewhere", marker);
      yield* Effect.flip(open().inspect);
      yield* fs.remove(marker);
      yield* fs.writeFileString(marker, randomUUID());
      yield* Effect.flip(open().connect(pin.identity));
      yield* fs.writeFileString(marker, volume);
      const key = "fleetfrog-" + randomUUID() + "-20261228T120000000Z.tar";
      yield* fs.writeFileString(path.join(directory, key), "mine");
      const folder = yield* open().connect(pin.identity);
      yield* folder.write(Stream.make(new Uint8Array(10)), () => Effect.void);
      yield* Stream.runDrain(yield* folder.download);
      yield* Effect.flip(folder.publish(key));
      assert.equal(yield* fs.readFileString(path.join(directory, key)), "mine");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  ),
);

test(
  "a stalled mount times out without starting a second worker",
  { skip: process.platform !== "linux" && "Requires Linux mount information." },
  liveEffect(() =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped();
      const mounts = path.join(directory, "stalled");
      execFileSync("mkfifo", [mounts]);
      const folder = mountedFolder({ directory, mounts }, 250);

      const pending = yield* Effect.forkChild(Effect.flip(folder.inspect), {
        startImmediately: true,
      });

      const busy = yield* Effect.flip(folder.inspect);
      assert.match(busy.message, /busy/u);
      const failure = yield* Fiber.join(pending);
      assert.match(failure.message, /stopped responding/u);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.timeout("4 seconds")),
  ),
);

test(
  "a replacement at a recorded filename survives pruning",
  { skip: process.platform !== "linux" && "Requires Linux mount information." },
  liveEffect(() =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped();

      const location = {
        directory: path.join(root, "drive"),
        mounts: path.join(root, "mountinfo"),
      };

      yield* prepareBackupFolder(location);
      const drive = mountedFolder(location);
      const { identity } = yield* drive.inspect;
      const prefix = "fleetfrog-" + randomUUID();

      const write = Effect.fnUntraced(function* (key: string) {
        const folder = yield* drive.connect(identity);

        yield* folder.write(Stream.make(new Uint8Array(10)), () => Effect.void);
        yield* Stream.runDrain(yield* folder.download);
        const stamp = yield* folder.publish(key);

        return { folder, stamp };
      });

      const old = prefix + "-20261227T120000000Z.tar";
      const { stamp } = yield* Effect.scoped(write(old));
      const oldFile = path.join(location.directory, old);
      yield* fs.rename(oldFile, oldFile + ".saved");
      yield* fs.writeFileString(oldFile, "0123456789");
      const { folder } = yield* write(prefix + "-20261228T120000000Z.tar");
      yield* Effect.flip(folder.remove(old, stamp));
      assert.equal(yield* fs.readFileString(oldFile), "0123456789");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  ),
);
