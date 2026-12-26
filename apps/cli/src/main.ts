#!/usr/bin/env node
import { NodeRuntime, NodeServices } from "@effect/platform-node";
import { Console, Effect, Layer, Predicate, Record, Schema, SchemaAST, String } from "effect";
import { CliError, CliOutput, Command, Flag } from "effect/cli";

import { clientFailure, internalError } from "@fleetfrog/client-tools/clientFailure";
import { operations, repoPulls } from "@fleetfrog/client-tools/operations";
import { Count } from "@fleetfrog/protocol/domain/count";

import packageJson from "../package.json" with { type: "json" };
import { cliDescription, cliName, groupCommands, summarize } from "./groupCommands.ts";
import { hubConnection } from "./hubConnection.ts";
import { libraryDownload } from "./libraryDownload.ts";
import { librarySave } from "./librarySave.ts";
import { describeContents } from "./localFiles.ts";
import { mcp } from "./mcp.ts";
import { withCurrentFlags, wrongFlags } from "./wrongFlags.ts";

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
  ["repos", " Use --pull-requests for open pull requests. Pages start at 0."],
  ["history-session", " Without --offset, events come back whole."],
  ["library-search", " Here, give the file's path with --file instead of sha256."],
  [
    "library-read",
    " This command only describes an image. Use library-download, then open the file to see it.",
  ],
]);

const startMcp = Command.make("mcp", {}, () => mcp).pipe(
  Command.withDescription("Start the MCP server on standard input and output."),
);

const commands = operations.map(({ name: tool, newIds, description, schema, run }) => {
  const name = cliName(tool);

  const fields =
    name === "repos"
      ? { ...repoPulls.schema.fields, pullRequests: Schema.optionalKey(Schema.Boolean) }
      : schema.fields;

  const flags = Record.map(fields, (field, key) => {
    const type = SchemaAST.toEncoded(field.ast);
    const flagName = String.kebabCase(key);

    if (name === "repos" && key === "page") {
      return Flag.Int(flagName).pipe(Flag.withSchema(Count), Flag.withDefault(undefined));
    }

    if (key === "input") {
      return json(flagName).pipe(
        Flag.withDescription("JSON object with the fields shown by actions."),
      );
    }

    if (key === "target" && name !== "actions") {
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

    if (key === "sha256") {
      return Flag.String("file").pipe(
        Flag.withDefault(undefined),
        Flag.withDescription("A file on this computer, to find by its checksum."),
      );
    }

    if (newIds.some((idKey) => idKey === key)) {
      return Flag.String(flagName).pipe(
        Flag.withDefault(Effect.sync(() => crypto.randomUUID())),
        Flag.withDescription("Generated if omitted. Reuse on retry."),
      );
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
      const { project: projectId, commandId, linkId, sha256: file } = args;

      const showRetryIds =
        newIds.length > 0
          ? Console.error(JSON.stringify({ projectId, commandId, linkId }))
          : Effect.void;

      const pulls = name === "repos" && args.pullRequests === true;
      const execute = pulls ? repoPulls.run : run;

      const input =
        name === "repos" ? { machine: args.machine, ...(pulls && { page: args.page }) } : args;

      const { value: result } = yield* execute(
        {
          ...Record.filter(input, (value) => value !== undefined),
          ...(Predicate.isString(file) && { sha256: (yield* describeContents(file)).sha256 }),
        },
        showRetryIds.pipe(Effect.andThen(hubConnection)),
      );

      yield* Console.log(Predicate.isString(result) ? result : JSON.stringify(result, null, 2));
    }),
  ).pipe(Command.withDescription(cliDescription(description) + (help.get(name) ?? "")), summarize);
});

const quietPresenter = CliOutput.layerPresenter({
  present: (event) =>
    event._tag === "InvalidInvocation" ? Effect.void : CliOutput.defaultPresenter.present(event),
});

const cli = Command.make("fleetfrog-cli").pipe(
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
);

Command.runWith(cli, { version: packageJson.version })(
  withCurrentFlags(process.argv.slice(2)),
).pipe(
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
