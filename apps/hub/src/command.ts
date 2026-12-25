#!/usr/bin/env node
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Cause, Console, Effect, Layer, Logger, Runtime } from "effect";
import { Command, Flag } from "effect/cli";

import { buildName } from "@fleetfrog/protocol/domain/buildName";

import { AuthSettingsStore } from "./auth/authSettingsStore.ts";
import { createSetUpCode } from "./auth/setUpCode.ts";
import { hubCommit, hubVersion } from "./hubBuild.ts";
import { HubConfig } from "./hubConfig.ts";
import { backUp } from "./installation/backUp.ts";
import { restore } from "./installation/restore.ts";
import { undoUpgrade } from "./installation/upgrade.ts";
import { InvalidHubSetup } from "./invalidHubSetup.ts";
import { emptyLibrary } from "./library/emptyLibrary.ts";
import { folderStorage } from "./library/folderStorage.ts";
import { HubConnection } from "./persistence/database.ts";

const installation = folderStorage.pipe(
  Layer.provideMerge(HubConnection),
  Layer.provideMerge(HubConfig.layer),
);

const setUpCode = Command.make("set-up-code", {}, () =>
  Effect.gen(function* () {
    if ((yield* AuthSettingsStore).overridden) {
      return yield* new InvalidHubSetup({
        message:
          "Sign-in is off, so nobody can use a set-up code. Remove FLEETFROG_AUTH_MODE from the hub's environment and deploy it again, then get a code.",
      });
    }

    return yield* Console.log(`${yield* createSetUpCode()}

Open /set-up on the dashboard and enter this code with your email address and a new password. It works once, for the next hour.`);
  }).pipe(Effect.provide(AuthSettingsStore.layer)),
).pipe(
  Command.withDescription(
    "Print a code that creates an admin account, or sets a new password for an existing one.",
  ),
);

Command.make("fleetfrog-hub").pipe(
  Command.withDescription("Look after a FleetFrog hub from its server."),
  Command.withSubcommands([
    setUpCode,
    Command.make("backup", {}, () => backUp).pipe(
      Command.withDescription(
        "Write a backup of the database, the Library's files and the agents' certificate to standard output. The hub can keep running.",
      ),
    ),
    Command.make(
      "restore",
      {
        replace: Flag.Boolean("replace").pipe(
          Flag.withDescription(
            "Delete what this installation holds and put the backup in its place.",
          ),
          Flag.withDefault(false),
        ),
      },
      restore,
    ).pipe(Command.withDescription("Restore a backup from standard input. Stop the hub first.")),
    Command.make("undo-upgrade", {}, () => undoUpgrade).pipe(
      Command.withDescription(
        "Return to the copy of the database that the hub saved before its last upgrade. Stop the hub and set its image to the version you used before.",
      ),
    ),
    Command.make("empty-library", {}, () => emptyLibrary).pipe(
      Command.withDescription(
        "Start again with an empty Library after losing its files. Everything saved so far stays listed, but without its files.",
      ),
    ),
  ]),
  Command.provide(installation),
  Command.run({ version: buildName(hubVersion, hubCommit) }),
  Effect.tapErrorTag("InstallationFailure", ({ cause }) =>
    cause ? Effect.logError(cause) : Effect.void,
  ),
  Effect.tapErrorTag(["InstallationFailure", "InvalidHubSetup"], ({ message }) =>
    Console.error(message),
  ),
  Effect.tapCause((cause) =>
    Cause.hasInterruptsOnly(cause) || !Runtime.getErrorReported(Cause.squash(cause))
      ? Effect.void
      : Effect.logError(cause),
  ),
  Effect.provide(NodeServices.layer),
  Effect.provideService(Logger.LogToStderr, true),
  NodeRuntime.runMain({ disableErrorReporting: true }),
);
