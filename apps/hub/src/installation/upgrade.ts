import path from "node:path";

import { Console, DateTime, Effect, FileSystem, Option, Predicate } from "effect";

import { HubConfig } from "../hubConfig.ts";
import { diagnostic } from "../hubTracing.ts";
import { InvalidHubSetup } from "../invalidHubSetup.ts";
import { databaseMigration, newestMigration } from "../persistence/migrationHistory.ts";
import {
  detailsFile,
  dumpDatabase,
  dumpFile,
  readDetails,
  restoreDatabase,
  syncPath,
  writeDetails,
} from "./databaseBackup.ts";
import { describeTime } from "./describeTime.ts";
import { InstallationFailure } from "./installationFailure.ts";
import { requireStoppedHub } from "./requireStoppedHub.ts";
import {
  cloneDatabase,
  discardClone,
  finishClone,
  logCloneCleanup,
  readClone,
} from "./upgradeClone.ts";

const copyDirectory = HubConfig.useSync(({ dataDirectory }) =>
  path.join(path.resolve(dataDirectory), "before-upgrade"),
);

const readableCopy = Effect.gen(function* () {
  const directory = yield* copyDirectory;
  const fs = yield* FileSystem.FileSystem;

  if (!(yield* fs.exists(path.join(directory, dumpFile))) && !(yield* readClone(directory))) {
    return Option.none();
  }

  const details = yield* Effect.option(readDetails(directory));
  const newest = yield* newestMigration;

  return Option.filter(details, ({ migration }) => migration <= newest);
});

const discardCopy = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const directory = yield* copyDirectory;
  yield* discardClone(directory);
  yield* fs.remove(directory, { recursive: true, force: true });
});

export const discardRestoredCopy = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  yield* fs.remove(path.join(yield* copyDirectory, detailsFile), { force: true });
  yield* discardCopy.pipe(Effect.catchTag("SqlError", logCloneCleanup));
});

export const refuseNewerDatabase = Effect.gen(function* () {
  const current = yield* databaseMigration;

  if (current === null || current <= (yield* newestMigration)) {
    return undefined;
  }

  const copy = yield* readableCopy;

  return yield* new InvalidHubSetup({
    message: Option.isNone(copy)
      ? "A newer version of FleetFrog has used this database, and this version can't read it. There's no copy this version can use. Start the newer image again, or restore a backup made before the upgrade."
      : `A newer version of FleetFrog has updated this database, and this version can't read it. Start the newer image again, or return to the copy of the database from ${describeTime(copy.value.takenAt)}, just before the upgrade. Everything saved since then is lost.
  docker compose stop hub
  docker compose run --rm hub fleetfrog-hub undo-upgrade`,
  });
});

function outOfSpace(error: unknown): boolean {
  if (Predicate.isString(error)) {
    return /No space left on device|Disk quota exceeded/.test(error);
  }

  return (
    (Predicate.hasProperty(error, "code") &&
      (error.code === "ENOSPC" || error.code === "EDQUOT" || error.code === "53100")) ||
    (Predicate.hasProperty(error, "cause") && outOfSpace(error.cause))
  );
}

const saveCopy = Effect.fnUntraced(function* (
  directory: string,
  migration: number,
  retry: boolean,
) {
  const fs = yield* FileSystem.FileSystem;
  yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 });
  yield* syncPath(path.dirname(directory));
  const takenAt = yield* DateTime.now;

  if (retry || migration < 137 || !(yield* cloneDatabase(directory))) {
    yield* dumpDatabase(directory, { upgrade: true });
  }

  yield* writeDetails(directory, { migration, takenAt });
});

const settleClone = Effect.gen(function* () {
  const directory = yield* copyDirectory;

  if (!(yield* readClone(directory))) {
    return;
  }

  const fs = yield* FileSystem.FileSystem;
  const current = yield* databaseMigration;

  if (
    current !== null &&
    (yield* fs.exists(path.join(directory, detailsFile))) &&
    (yield* readDetails(directory)).migration < current
  ) {
    yield* finishClone(directory);
  } else {
    yield* discardCopy;
  }
});

export const copyBeforeUpgrade = Effect.gen(function* () {
  const current = yield* databaseMigration;

  if (current === null || current >= (yield* newestMigration)) {
    return;
  }

  const directory = yield* copyDirectory;
  const retry = (yield* readClone(directory)) !== undefined;
  yield* Effect.logInfo("Saving a copy of the database before updating it");
  yield* discardCopy.pipe(Effect.tapErrorTag("SqlError", logCloneCleanup));
  yield* saveCopy(directory, current, retry).pipe(
    Effect.catchIf(outOfSpace, (error) =>
      Effect.andThen(
        discardCopy,
        Effect.logWarning(
          "There wasn't enough space to save a copy before the upgrade. The upgrade will continue. To go back, you'll need to restore a backup.",
          error,
        ),
      ),
    ),
  );
}).pipe(
  Effect.tapError((error) => Effect.logError(error)),
  Effect.mapError(
    () =>
      new InvalidHubSetup({
        message:
          "The hub couldn't save a copy of the database, so the upgrade stopped. Check the error above and try again. You can still run the previous version.",
      }),
  ),
);

export const finishUpgradeCopy = settleClone.pipe(
  Effect.withSpan("Installation.finishUpgradeCopy", diagnostic("job")),
  Effect.catch((error) =>
    Effect.logWarning(
      "Couldn't finish saving the copy from before the upgrade. Check the error and restart the hub to try again.",
      error,
    ),
  ),
);

export const undoUpgrade = Effect.gen(function* () {
  yield* requireStoppedHub;
  const current = yield* databaseMigration;

  if (current === null || current <= (yield* newestMigration)) {
    return yield* new InstallationFailure({
      message:
        "This version can read the database as it is, so nothing was changed. To undo an upgrade, first set the hub's image to the version you used before it.",
    });
  }

  const copy = yield* readableCopy;

  if (Option.isNone(copy)) {
    return yield* new InstallationFailure({
      message:
        "There's no copy of the database that this version can read. Start the newer image again, or restore a backup made before the upgrade.",
    });
  }

  const taken = describeTime(copy.value.takenAt);
  yield* Console.error(`Returning to the copy from ${taken}…`);
  const directory = yield* copyDirectory;
  yield* finishClone(directory).pipe(
    Effect.mapError(
      (cause) =>
        new InstallationFailure({
          cause,
          message:
            "Couldn't finish saving the copy from before the upgrade. The database hasn't changed. Check the error and try again.",
        }),
    ),
  );
  yield* requireStoppedHub;
  yield* restoreDatabase(directory);

  return yield* Console.log(
    `The database is as it was on ${taken}. Start the hub with docker compose up -d --wait. Everyone has to sign in again.`,
  );
}).pipe(Effect.withSpan("Installation.undoUpgrade"));
