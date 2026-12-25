import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { Readable } from "node:stream";

import { NodeServices } from "@effect/platform-node";
import { ConfigProvider, Effect, FileSystem, Layer, Stream } from "effect";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { createAgeKey, encryptedTo, type AgeKey } from "../backups/ageFiles.ts";
import { saveBackupKey } from "../backups/backupKeyFile.ts";
import { HubConfig } from "../hubConfig.ts";
import { openArchive } from "./archiveFile.ts";

const archive = Buffer.concat([Buffer.from("database.dump"), randomBytes(300_000)]);

const collect = <E, R>(content: Stream.Stream<Uint8Array, E, R>) =>
  Stream.runCollect(content).pipe(Effect.map((chunks) => Buffer.concat(chunks)));

const encrypted = Effect.fnUntraced(function* ({ recipient }: AgeKey) {
  return yield* collect(yield* encryptedTo(recipient)(Stream.make(archive)));
});

const opened = (file: Buffer) =>
  openArchive(Readable.from([file], { objectMode: false })).pipe(
    Effect.flatMap(({ content }) => collect(content)),
  );

const withHub =
  (environment: Record<string, string> = {}) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dataDirectory = yield* fs.makeTempDirectoryScoped({ directory: tmpdir() });

      return yield* effect.pipe(
        Effect.provide(
          HubConfig.layer.pipe(
            Layer.provideMerge(
              ConfigProvider.layer(
                ConfigProvider.fromUnknown({
                  FLEETFROG_DATA_DIR: dataDirectory,
                  FLEETFROG_DATABASE_URL: "postgresql://orchard",
                  ...environment,
                }),
              ),
            ),
          ),
        ),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

test(
  "a new machine opens an encrypted backup with the key from the page",
  liveEffect(() =>
    Effect.gen(function* () {
      const key = yield* createAgeKey;
      const file = yield* encrypted(key);
      assert.equal(file.includes("database.dump"), false);

      const restored = yield* opened(file).pipe(
        withHub({ FLEETFROG_BACKUP_KEY: `# FleetFrog backup key\n${key.secret}\n` }),
      );

      assert(archive.equals(restored));
    }),
  ),
);

test(
  "a hub that still has its key doesn't ask for it",
  liveEffect(() =>
    Effect.gen(function* () {
      const key = yield* createAgeKey;
      const file = yield* encrypted(key);
      const restored = yield* saveBackupKey(key).pipe(Effect.andThen(opened(file)), withHub());
      assert(archive.equals(restored));
    }),
  ),
);

test(
  "a backup that isn't encrypted needs no key",
  liveEffect(() =>
    Effect.gen(function* () {
      assert(archive.equals(yield* opened(archive).pipe(withHub())));
      assert.equal((yield* opened(Buffer.alloc(0)).pipe(withHub())).byteLength, 0);
    }),
  ),
);

test(
  "a missing, mistyped or different key stops the restore and says why",
  liveEffect(() =>
    Effect.gen(function* () {
      const file = yield* encrypted(yield* createAgeKey);
      const { secret } = yield* createAgeKey;

      const problem = (environment: Record<string, string>) =>
        opened(file).pipe(withHub(environment), Effect.flip, Effect.map(String));

      assert.match(yield* problem({}), /this backup is encrypted/);
      assert.match(yield* problem({ FLEETFROG_BACKUP_KEY: "orchard" }), /isn't a backup key/);
      assert.match(yield* problem({ FLEETFROG_BACKUP_KEY: secret }), /doesn't open the backup/);
    }),
  ),
);

test(
  "a backup that was cut short or changed is refused",
  liveEffect(() =>
    Effect.gen(function* () {
      const key = yield* createAgeKey;
      const file = yield* encrypted(key);
      const changed = Buffer.from(file);
      changed.writeUInt8(changed.readUInt8(file.length - 100) ^ 1, file.length - 100);

      const checked = (backup: Buffer) =>
        openArchive(Readable.from([backup], { objectMode: false })).pipe(
          Effect.flatMap(({ content, requireWhole }) =>
            Effect.andThen(collect(content), requireWhole),
          ),
          withHub({ FLEETFROG_BACKUP_KEY: key.secret }),
        );

      yield* checked(file);

      for (const damaged of [file.subarray(0, -70_000), changed]) {
        assert.match(String(yield* Effect.flip(checked(damaged))), /damaged or incomplete/);
      }
    }),
  ),
);
