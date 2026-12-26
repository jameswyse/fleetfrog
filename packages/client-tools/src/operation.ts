import { DateTime, Effect, Predicate, Schema } from "effect";
import { RpcSerialization } from "effect/rpc";

import { Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { addDays, calendarDay } from "@fleetfrog/protocol/domain/calendarDay";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { UsageRead } from "@fleetfrog/protocol/domain/usage";

import {
  invalidArguments,
  NoAnswer,
  Rejected,
  Unavailable,
  UnreadableReply,
  type ClientFailure,
  type LibraryRefusal,
} from "./clientFailure.ts";

import type { RpcClientError } from "effect/rpc";

import type { ActionChanged, InvalidAction } from "@fleetfrog/protocol/dashboard/clientActions";
import type { Client } from "@fleetfrog/protocol/dashboard/clientApi";
import type {
  Conflict,
  EditRejection,
  ProjectsUnavailable,
  SearchTimeout,
} from "@fleetfrog/protocol/dashboard/clientRpcs";
import type { StorageUnavailable } from "@fleetfrog/protocol/domain/storageUnavailable";
import type { UploadedImage } from "@fleetfrog/protocol/domain/uploadedImage";
import type { ShownFiles } from "@fleetfrog/protocol/library/shownItem";

export const defaultLimit = 10;

export const dayFields = {
  from: Schema.optionalKey(UsageRead.fields.from),
  to: Schema.optionalKey(UsageRead.fields.to),
  timeZone: Schema.optionalKey(
    UsageRead.fields.timeZone.pipe(Schema.decodeTo(Schema.TimeZoneNamedFromString)),
  ),
};

export const chosenDays = Effect.fnUntraced(function* ({
  from,
  to,
  timeZone = DateTime.zoneMakeLocal(),
}: {
  readonly from?: string;
  readonly to?: string;
  readonly timeZone?: DateTime.TimeZone.Named;
}) {
  const last = to ?? calendarDay(yield* DateTime.now, timeZone);

  return { from: from ?? addDays(last, -29), to: last, timeZone: timeZone.id };
});

export const machineFilter = Schema.optionalKey(MachineId.check(Schema.isLowercased()));

export const inProject = <Id, Fields extends { readonly projectId: Id }>({
  projectId: project,
  ...fields
}: Fields & { readonly projectId: Id }) => ({ project, ...fields });

export const earlierNames = { project: "projectId", machine: "machineId" } as const;

const currentNames = new Map<string, string>(
  Object.entries(earlierNames).map(([name, earlier]) => [earlier, name]),
);

function withCurrentNames(args: unknown, fields: Schema.Struct.Fields) {
  if (!Predicate.isObject(args)) {
    return args;
  }

  return Object.fromEntries(
    Object.entries(args).map(([key, value]) => {
      const name = currentNames.get(key);

      return [name !== undefined && name in fields && !(name in args) ? name : key, value];
    }),
  );
}

export interface Connection {
  readonly client: Client;
  readonly origin: string;
}

export function requestResult<
  A,
  E extends Conflict | Denied | SearchTimeout | LibraryRefusal | ActionChanged | InvalidAction =
    never,
>(
  call: Effect.Effect<
    A,
    E | EditRejection | StorageUnavailable | ProjectsUnavailable | RpcClientError.RpcClientError
  >,
) {
  return call.pipe(
    Effect.timeout("15 seconds"),
    Effect.mapError((error) => {
      switch (error._tag) {
        case "ActionChanged":
        case "InvalidAction":
        case "Conflict":
        case "Denied":
        case "SearchTimeout":
        case "LibraryChecksumNeeded":
        case "LibraryFileMissing":
        case "LibraryFileTooLarge":
        case "LibraryFolderNeedsProject":
        case "LibraryFull":
        case "LibraryItemArchived":
        case "LibraryItemMissing":
        case "LibraryReplacementRefused":
        case "LibraryUnavailable":
        case "LibraryVersionMissing":
        case "LibraryVersionOutOfDate":
          return error;
        case "StorageUnavailable":
        case "ProjectsUnavailable":
        case "TimeoutError":
          return new Unavailable();
        case "RpcClientError":
          return error.reason._tag === "RpcClientDefect" &&
            error.reason.cause instanceof RpcSerialization.NdjsonDecodeError
            ? new UnreadableReply({ change: true })
            : new Unavailable();
        case "ProjectNotVisible":
        case "RevisionConflict":
        case "ProjectMissing":
        case "LinkMissing":
        case "DuplicateLink":
        case "CommandIdReused":
          return new Rejected({ rejection: error });

        default: {
          const _exhaustive: never = error;

          return _exhaustive;
        }
      }
    }),
    Effect.catchDefect((defect) =>
      Schema.isSchemaError(defect) ? new UnreadableReply({ change: true }) : Effect.die(defect),
    ),
  );
}

export const readFrom =
  (hub: string) =>
  <A, E, R>(read: Effect.Effect<A, E | Unavailable, R>) =>
    read.pipe(
      Effect.catchIf(
        (error) => error instanceof Unavailable,
        () => new NoAnswer({ hub }),
      ),
      Effect.catchIf(
        (error) => error instanceof UnreadableReply,
        () => new UnreadableReply({ change: false }),
      ),
    );

export const readNames = (client: Client, chosen?: string | null) =>
  client("ReadProjects", {}).pipe(
    Effect.filterOrFail(
      ({ projects }) => !chosen || projects.some(({ projectId }) => projectId === chosen),
      () => new Denied(),
    ),
    Effect.catchTag("ProjectsUnavailable", () => Effect.succeed({ projects: [], machines: [] })),
    Effect.map(({ projects, machines }) => {
      const projectNames = new Map(projects.map(({ projectId, name }) => [projectId, name]));
      const machineNames = new Map(machines.map(({ machineId, label }) => [machineId, label]));

      return ({
        project,
        machine,
      }: {
        readonly project: string | null;
        readonly machine: string | null;
      }) => ({
        projectName: (project && projectNames.get(project)) ?? null,
        machineName: (machine && machineNames.get(machine)) ?? null,
      });
    }),
  );

type NewId = "project" | "commandId" | "linkId" | "save";

type Impact = "read" | "additive" | "destructive";

interface Answer {
  readonly value: unknown;
  readonly image: UploadedImage | null;
  readonly shownFiles?: ShownFiles;
}

export function answeringOperation<const Name extends string, A>(
  name: Name,
  impact: Impact,
  newIds: ReadonlyArray<keyof A & NewId>,
  description: string,
  schema: Schema.Decoder<A> & { readonly fields: Schema.Struct.Fields },
  handle: (client: Client, input: A, origin: string) => Effect.Effect<Answer, ClientFailure>,
) {
  const run = Effect.fnUntraced(function* <E, R>(
    args: unknown,
    connection: Effect.Effect<Connection, E, R>,
  ) {
    const input = yield* Schema.decodeUnknownEffect(schema, {
      errors: "all",
      onExcessProperty: "error",
    })(withCurrentNames(args, schema.fields)).pipe(Effect.mapError(invalidArguments));

    const { client, origin } = yield* connection;

    const answer = handle(client, input, origin);

    return yield* impact === "read" ? answer.pipe(readFrom(origin)) : answer;
  }, Effect.scoped);

  return { name, newIds, impact, description, schema, run };
}

export const operation = <const Name extends string, A>(
  name: Name,
  impact: Impact,
  newIds: ReadonlyArray<keyof A & NewId>,
  description: string,
  schema: Schema.Decoder<A> & { readonly fields: Schema.Struct.Fields },
  handle: (client: Client, input: A, origin: string) => Effect.Effect<unknown, ClientFailure>,
) =>
  answeringOperation(name, impact, newIds, description, schema, (client, input, origin) =>
    handle(client, input, origin).pipe(Effect.map((value) => ({ value, image: null }))),
  );

export const typedOperation = <const Name extends string, A, Answered>(
  name: Name,
  description: string,
  schema: Schema.Decoder<A> & { readonly fields: Schema.Struct.Fields },
  output: Schema.Codec<unknown, Answered> & { readonly fields: Schema.Struct.Fields },
  handle: (
    client: Client,
    input: A,
    origin: string,
  ) => Effect.Effect<NoInfer<Answered>, ClientFailure>,
) => ({ ...operation(name, "read", [], description, schema, handle), output });
