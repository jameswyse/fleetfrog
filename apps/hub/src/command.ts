#!/usr/bin/env node
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Effect, Layer } from "effect";
import { Command } from "effect/cli";

import packageJson from "../package.json" with { type: "json" };
import { AuthSettingsStore } from "./auth/authSettingsStore.ts";
import { createSetUpCode } from "./auth/setUpCode.ts";
import { HubConfig } from "./hubConfig.ts";
import { Database } from "./persistence/database.ts";

const setUpCode = Command.make("set-up-code", {}, () =>
  createSetUpCode().pipe(
    Effect.flatMap((code) =>
      Console.log(`${code}

Open /set-up on the dashboard and enter this code with your email address and a new password. It works once, for the next hour.`),
    ),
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
