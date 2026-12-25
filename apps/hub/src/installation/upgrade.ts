import path from "node:path";

import { Console, Effect, FileSystem, Option } from "effect";

import { HubConfig } from "../hubConfig.ts";
import { InvalidHubSetup } from "../invalidHubSetup.ts";
import { databaseMigration, newestMigration } from "../persistence/migrationHistory.ts";
import { readDetails, restoreDatabase, saveDatabase } from "./databaseBackup.ts";
import { describeTime } from "./describeTime.ts";
import { InstallationFailure } from "./installationFailure.ts";
import { requireStoppedHub } from "./requireStoppedHub.ts";

const copyDirectory = HubConfig.useSync(({ dataDirectory }) =>
  path.join(path.resolve(dataDirectory), "before-upgrade"),
);

const readableCopy = Effect.gen(function* () {
  const details = yield* Effect.option(readDetails(yield* copyDirectory));
  const newest = yield* newestMigration;

  return Option.filter(details, ({ migration }) => migration <= newest);
});

export const discardCopy = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  yield* fs.remove(yield* copyDirectory, { recursive: true, force: true });
});

export const refuseNewerDatabase = Effect.gen(function* () {
  const current = yield* databaseMigration;

  if (current === null || current <= (yield* newestMigration)) {
    return undefined;
  }

  const copy = yield* readableCopy;

  return yield* new InvalidHubSetup({
    message: Option.isNone(copy)
      ? "A newer version of FleetFrog has used this database, and this version can't read it. Start the hub image you used before or a newer one. To return to this version, restore a backup made before the upgrade."
      : `A newer version of FleetFrog has updated this database, and this version can't read it. Start the newer image again, or return to the copy of the database from ${describeTime(copy.value.takenAt)}, just before the upgrade. Everything saved since then is lost.
  docker compose stop hub
  docker compose run --rm hub fleetfrog-hub undo-upgrade`,
  });
});

export const copyBeforeUpgrade = Effect.gen(function* () {
  const current = yield* databaseMigration;

  if (current === null || current >= (yield* newestMigration)) {
    return;
  }

  const fs = yield* FileSystem.FileSystem;
  const directory = yield* copyDirectory;

  yield* Effect.logInfo("Saving a copy of the database before updating it");

  yield* discardCopy.pipe(
    Effect.andThen(fs.makeDirectory(directory, { recursive: true, mode: 0o700 })),
    Effect.andThen(saveDatabase(directory, { migration: current })),
    Effect.catch((error) =>
      Effect.logWarning(
        "Couldn't save a copy of the database, so this upgrade can only be undone with a backup",
        error,
      ).pipe(Effect.andThen(Effect.ignore(discardCopy))),
    ),
  );
});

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
  yield* restoreDatabase(yield* copyDirectory);

  return yield* Console.log(
    `The database is as it was on ${taken}. Start the hub with docker compose up -d --wait. Everyone has to sign in again.`,
  );
}).pipe(Effect.withSpan("Installation.undoUpgrade"));
