#!/usr/bin/env node
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Effect, Layer, Predicate, Record, Schema, SchemaAST, String } from "effect";
import { CliError, CliOutput, Command, Flag } from "effect/cli";

import { clientFailure, internalError } from "@fleetfrog/client-tools/clientFailure";
import { operations } from "@fleetfrog/client-tools/operations";
import { ProjectCommand } from "@fleetfrog/protocol/projects";

import packageJson from "../package.json" with { type: "json" };
import { groupCommands, summarize } from "./groupCommands.ts";
import { hubConnection } from "./hubConnection.ts";
import { libraryDownload } from "./libraryDownload.ts";
import { librarySave } from "./librarySave.ts";
import { mcp } from "./mcp.ts";
import { wrongFlags } from "./wrongFlags.ts";

const json = (name: string) =>
  Flag.String(name).pipe(Flag.withSchema(Schema.fromJsonString(Schema.Json)));

function largest(field: Schema.Constraint) {
  const { maximum } = Schema.toJsonSchemaDocument(field).schema;

  return Predicate.isNumber(maximum) && maximum < Number.MAX_SAFE_INTEGER ? maximum : null;
}

const either = new Intl.ListFormat("en-AU", { type: "disjunction" });

function choices(type: SchemaAST.AST) {
  const options = SchemaAST.isUnion(type) ? type.types : [type];

  return options.every(SchemaAST.isLiteral)
    ? [`Use ${either.format(options.map(({ literal }) => `${literal}`))}.`]
    : [];
}

const help = new Map<string, string>([
  ["history-session", " Without --offset, events come back whole."],
  [
    "library-read",
    " This command only describes an image. Use library-download, then open the file to see it.",
  ],
]);

const startMcp = Command.make("mcp", {}, () => mcp).pipe(
  Command.withDescription("Start the MCP server on standard input and output."),
);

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

    const required = !SchemaAST.isOptional(type);
    const most = key === "limit" ? largest(field) : null;

    return Flag.withDescription(
      required ? flag : Flag.withDefault(flag, undefined),
      [
        ...(required ? ["Required."] : []),
        ...choices(type),
        ...(most === null ? [] : [`At most ${most}.`]),
      ].join(" "),
    );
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
  ).pipe(Command.withDescription(description + (help.get(name) ?? "")), summarize);
});

const quietPresenter = CliOutput.layerPresenter({
  present: (event) =>
    event._tag === "InvalidInvocation" ? Effect.void : CliOutput.defaultPresenter.present(event),
});

Command.make("fleetfrog-cli").pipe(
  Command.withDescription(
    "Read your FleetFrog projects, sessions, usage and Library. Set FLEETFROG_HUB_URL to your hub's address and FLEETFROG_PROJECTS_TOKEN to a token from Settings › Clients. Run fleetfrog-cli <command> --help for everything a command can do.",
  ),
  Command.withSubcommands(
    groupCommands([
      ...commands,
      summarize(librarySave),
      summarize(libraryDownload),
      summarize(startMcp),
    ]),
  ),
  Command.run({ version: packageJson.version }),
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
  Effect.provide(Layer.merge(NodeServices.layer, quietPresenter)),
  NodeRuntime.runMain({ disableErrorReporting: true }),
);
