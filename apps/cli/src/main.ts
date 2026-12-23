#!/usr/bin/env node
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Effect, Predicate, Record, Schema, SchemaAST, String } from "effect";
import { CliError, Command, Flag } from "effect/cli";

import { clientFailure, internalError } from "@fleetfrog/client-tools/clientFailure";
import { operations } from "@fleetfrog/client-tools/operations";
import { ProjectCommand } from "@fleetfrog/protocol/projects";

import packageJson from "../package.json" with { type: "json" };
import { hubConnection } from "./hubConnection.ts";
import { libraryDownload } from "./libraryDownload.ts";
import { librarySave } from "./librarySave.ts";
import { mcp } from "./mcp.ts";
import { wrongFlags } from "./wrongFlags.ts";

const json = (name: string) =>
  Flag.String(name).pipe(Flag.withSchema(Schema.fromJsonString(Schema.Json)));

const help = new Map<string, string>([
  ["history-session", " Without --offset, events come back whole."],
  [
    "library-read",
    " This command only describes an image. Use library-download, then open the file to see it.",
  ],
]);

const commands = operations.map(({ name, newIds, description, schema, run }) => {
  const flags = Record.map(schema.fields, (field, key) => {
    const type = SchemaAST.toEncoded(field.ast);
    const flagName = String.kebabCase(key);

    if (key === "target") {
      return json(flagName).pipe(
        Flag.withDescription(
          'JSON with "_tag" and string fields. Use Folder with machineId and absolute path, JiraProject with site hostname and key, JiraBoard with site hostname and boardId, SentryProject with organization slug and projectId, or AwsAccount with accountId and optional region.',
        ),
      );
    }

    if (key === "library") {
      return json(flagName).pipe(
        Flag.withDefault(undefined),
        Flag.withDescription('JSON with the item ID and version number: {"item":"…","version":1}.'),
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

    const flag: Flag.Flag<unknown> = SchemaAST.isBoolean(type)
      ? Flag.Boolean(flagName)
      : SchemaAST.isNumber(type)
        ? Flag.Int(flagName)
        : Flag.String(flagName);

    return SchemaAST.isOptional(type)
      ? Flag.withDefault(flag, undefined)
      : Flag.withDescription(flag, "Required.");
  });

  return Command.make(name, flags, (args) =>
    Effect.gen(function* () {
      if (newIds.length > 0) {
        const { projectId, commandId, linkId } = args;
        yield* Console.error(JSON.stringify({ projectId, commandId, linkId }));
      }

      const { value: result } = yield* run(
        Record.filter(args, (value) => value !== undefined),
        hubConnection,
      );

      yield* Console.log(Predicate.isString(result) ? result : JSON.stringify(result, null, 2));
    }),
  ).pipe(Command.withDescription(description + (help.get(name) ?? "")));
});

Command.make("fleetfrog-cli").pipe(
  Command.withDescription(
    "Manage FleetFrog projects, read history, and save and find files in the Library. Set FLEETFROG_HUB_URL and FLEETFROG_PROJECTS_TOKEN.",
  ),
  Command.withSubcommands([
    ...commands,
    librarySave,
    libraryDownload,
    Command.make("mcp", {}, () => mcp).pipe(
      Command.withDescription("Start the MCP server on standard input and output."),
    ),
  ]),
  Command.run({ version: packageJson.version, renderErrors: false }),
  Effect.catchTag("ShowHelp", (shown) =>
    shown.errors.length > 0 ? Effect.fail(shown) : Effect.void,
  ),
  Effect.tapError((error) =>
    Console.error(
      JSON.stringify(
        clientFailure(CliError.isCliError(error) ? wrongFlags(error) : error, String.kebabCase),
      ),
    ),
  ),
  Effect.tapDefect(() => Console.error(JSON.stringify(internalError))),
  Effect.provide(NodeServices.layer),
  NodeRuntime.runMain({ disableErrorReporting: true }),
);
