#!/usr/bin/env node
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Effect, Layer } from "effect";
import { Command } from "effect/cli";

import packageJson from "../package.json" with { type: "json" };
import { AuthSettingsStore } from "./auth/authSettingsStore.ts";
import { createSetUpCode } from "./auth/setUpCode.ts";
import { HubConfig } from "./hubConfig.ts";
import { Database, InvalidHubSetup } from "./persistence/database.ts";

const setUpCode = Command.make("set-up-code", {}, () =>
  Effect.gen(function* () {
    if ((yield* AuthSettingsStore).overridden) {
      return yield* new InvalidHubSetup({
        message:
          "Sign-in is off because FLEETFROG_AUTH_MODE is none, so nobody can use a set-up code. Remove it from the hub's environment, deploy the hub again and then get a code.",
      });
    }

    return yield* Console.log(`${yield* createSetUpCode()}

Open /set-up on the dashboard and enter this code with your email address and a new password. It works once, for the next hour.`);
  }).pipe(
    Effect.provide(
      AuthSettingsStore.layer.pipe(Layer.provide(Database), Layer.provide(HubConfig.layer)),
    ),
  ),
).pipe(
  Command.withDescription(
    "Print a code that creates an admin account, or sets a new password for an existing one",
  ),
);

Command.make("fleetfrog-hub").pipe(
  Command.withDescription("Look after a FleetFrog hub from its server"),
  Command.withSubcommands([setUpCode]),
  Command.run({ version: packageJson.version }),
  Effect.tapErrorTag("InvalidHubSetup", ({ message }) => Effect.logError(message)),
  Effect.provide(NodeServices.layer),
  NodeRuntime.runMain,
);
