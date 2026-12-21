#!/usr/bin/env node
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Effect, Record, Schema, SchemaAST, String } from "effect";
import { CliError, Command, Flag } from "effect/cli";

import { ProjectCommand } from "@fleetfrog/protocol/projects";

import packageJson from "../package.json" with { type: "json" };
import { clientFailure, Invalid } from "./clientFailure.ts";
import { mcp } from "./mcp.ts";
import { operations } from "./operations.ts";

const commands = operations.map(({ name, newIds, description, schema, run }) => {
  const flags = Record.map(schema.fields, (field, key) => {
    const type = SchemaAST.toEncoded(field.ast);
    const flagName = String.kebabCase(key);

    if (key === "target") {
      return Flag.String(flagName).pipe(
        Flag.withSchema(Schema.fromJsonString(Schema.Json)),
        Flag.withDescription(
          'JSON with "_tag" and string fields. Use Folder with machineId and absolute path, JiraProject with site hostname and key, JiraBoard with site hostname and boardId, SentryProject with organization slug and projectId, or AwsAccount with accountId and optional region.',
        ),
      );
    }

    if (key === "commandId" || key === "projectId" || key === "linkId") {
      const id = Flag.String(flagName).pipe(Flag.withSchema(ProjectCommand.cases.Link.fields[key]));

      return newIds.some((idKey) => idKey === key)
        ? id.pipe(
            Flag.withDefault(Effect.sync(() => crypto.randomUUID())),
            Flag.withDescription("Generated if omitted. Reuse on retry."),
          )
        : id.pipe(Flag.withDescription("Required."));
    }

    const flag: Flag.Flag<unknown> = SchemaAST.isNumber(type)
      ? Flag.Int(flagName)
      : Flag.String(flagName);

    return SchemaAST.isOptional(type)
      ? Flag.withDefault(flag, undefined)
      : Flag.withDescription(flag, "Required.");
  });

  const help =
    name === "history-session"
      ? " Use --from for more events. Add --offset to read part of the first event, starting at that character."
      : "";

  return Command.make(name, flags, (args) =>
    Effect.gen(function* () {
      if (newIds.length > 0) {
        const { projectId, commandId, linkId } = args;
        yield* Console.error(JSON.stringify({ projectId, commandId, linkId }));
      }

      const result = yield* run(Record.filter(args, (value) => value !== undefined));
      yield* Console.log(JSON.stringify(result, null, 2));
    }),
  ).pipe(Command.withDescription(description + help));
});

Command.make("fleetfrog-cli").pipe(
  Command.withDescription(
    "Manage FleetFrog projects and read history. Set FLEETFROG_HUB_URL and FLEETFROG_PROJECTS_TOKEN.",
  ),
  Command.withSubcommands([
    ...commands,
    Command.make("mcp", {}, () => mcp).pipe(
      Command.withDescription("Start the MCP server on standard input and output."),
    ),
  ]),
  Command.run({ version: packageJson.version, renderErrors: false }),
  Effect.tapError((error) =>
    Console.error(
      JSON.stringify(clientFailure(CliError.isCliError(error) ? new Invalid() : error)),
    ),
  ),
  Effect.tapDefect(() =>
    Console.error(
      JSON.stringify({
        reason: "InternalError",
        message:
          "An internal error stopped the command. Check the hub and confirm any edit before retrying with the same IDs.",
      }),
    ),
  ),
  Effect.provide(NodeServices.layer),
  NodeRuntime.runMain({ disableErrorReporting: true }),
);
