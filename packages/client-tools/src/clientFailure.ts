import { Array, Schema, SchemaIssue } from "effect";

import {
  Conflict,
  Denied,
  EditRejection,
  SearchTimeout,
} from "@fleetfrog/protocol/dashboard/clientRpcs";
import {
  LibraryChecksumNeeded,
  LibraryFileMissing,
  LibraryFileTooLarge,
  LibraryFolderNeedsProject,
  LibraryFull,
  LibraryItemArchived,
  LibraryItemMissing,
  LibraryReplacementRefused,
  LibraryUnavailable,
  type LibraryUploadError,
  LibraryVersionMissing,
  LibraryVersionOutOfDate,
} from "@fleetfrog/protocol/library/libraryItem";
import { ProjectCommand } from "@fleetfrog/protocol/projects";

import type { ActionChanged, InvalidAction } from "@fleetfrog/protocol/dashboard/clientActions";

const Problem = Schema.Struct({
  argument: Schema.NullOr(Schema.String),
  message: Schema.String,
});
export type Problem = typeof Problem.Type;

export class Invalid extends Schema.TaggedError<Invalid, { readonly brand: unique symbol }>()(
  "Invalid",
  { problems: Schema.Array(Problem) },
) {}
export class PlanLimitsDenied extends Schema.TaggedError<
  PlanLimitsDenied,
  { readonly brand: unique symbol }
>()("PlanLimitsDenied", {}) {}
export class ProblemConflict extends Schema.TaggedError<
  ProblemConflict,
  { readonly brand: unique symbol }
>()("ProblemConflict", {}) {}
export class Configuration extends Schema.TaggedError<
  Configuration,
  { readonly brand: unique symbol }
>()("Configuration", {}) {}
export class Unavailable extends Schema.TaggedError<
  Unavailable,
  { readonly brand: unique symbol }
>()("Unavailable", {}) {}
export class NoAnswer extends Schema.TaggedError<NoAnswer, { readonly brand: unique symbol }>()(
  "NoAnswer",
  { hub: Schema.String },
) {}
export class UnreadableReply extends Schema.TaggedError<
  UnreadableReply,
  { readonly brand: unique symbol }
>()("UnreadableReply", { change: Schema.Boolean }) {}
export class Rejected extends Schema.TaggedError<Rejected, { readonly brand: unique symbol }>()(
  "Rejected",
  {
    rejection: EditRejection,
  },
) {}

export class LocalFileUnreadable extends Schema.TaggedError<
  LocalFileUnreadable,
  { readonly brand: unique symbol }
>()("LocalFileUnreadable", { path: Schema.String }) {}
export class LocalFileExists extends Schema.TaggedError<
  LocalFileExists,
  { readonly brand: unique symbol }
>()("LocalFileExists", { path: Schema.String }) {}
export class LocalFileUnwritable extends Schema.TaggedError<
  LocalFileUnwritable,
  { readonly brand: unique symbol }
>()("LocalFileUnwritable", { path: Schema.String }) {}
export class LocalFolderLinked extends Schema.TaggedError<
  LocalFolderLinked,
  { readonly brand: unique symbol }
>()("LocalFolderLinked", { path: Schema.String }) {}

export class LocalGitFolderRefused extends Schema.TaggedError<
  LocalGitFolderRefused,
  { readonly brand: unique symbol }
>()("LocalGitFolderRefused", { path: Schema.String }) {}

export class SaveIdReused extends Schema.TaggedError<
  SaveIdReused,
  { readonly brand: unique symbol }
>()("SaveIdReused", {}) {}
export class NothingToSave extends Schema.TaggedError<
  NothingToSave,
  { readonly brand: unique symbol }
>()("NothingToSave", {}) {}

const LibraryRefusal = Schema.Union([
  LibraryChecksumNeeded,
  LibraryFileMissing,
  LibraryFileTooLarge,
  LibraryFolderNeedsProject,
  LibraryFull,
  LibraryItemArchived,
  LibraryItemMissing,
  LibraryReplacementRefused,
  LibraryUnavailable,
  LibraryVersionMissing,
  LibraryVersionOutOfDate,
]);
export type LibraryRefusal = typeof LibraryRefusal.Type;

const ids = ProjectCommand.cases.Link.fields;

export class Unconfirmed extends Schema.TaggedError<
  Unconfirmed,
  { readonly brand: unique symbol }
>()("Unconfirmed", {
  projectId: ids.projectId,
  commandId: ids.commandId,
  linkId: Schema.optionalKey(ids.linkId),
  retry: Schema.Union([
    Unavailable,
    UnreadableReply,
    Conflict,
    Denied,
    SearchTimeout,
    LibraryRefusal,
    Rejected,
  ]),
}) {}

export type ClientFailure =
  | Invalid
  | ActionChanged
  | InvalidAction
  | PlanLimitsDenied
  | ProblemConflict
  | Configuration
  | Unavailable
  | NoAnswer
  | UnreadableReply
  | Conflict
  | Denied
  | SearchTimeout
  | LibraryRefusal
  | LibraryUploadError
  | LocalFileExists
  | LocalFileUnreadable
  | LocalFileUnwritable
  | LocalFolderLinked
  | LocalGitFolderRefused
  | NothingToSave
  | SaveIdReused
  | Rejected
  | Unconfirmed;

const messages = {
  ActionChanged:
    "This changed since you read it. Call actions again and review the difference before trying again.",
  InvalidAction:
    "Check the action and its input with actions. For other settings, ask your person to open Settings in the dashboard.",
  Invalid: "Check the arguments against the command or tool description.",
  Configuration:
    "Set FLEETFROG_HUB_URL to your hub's address, such as https://hub.example.com, and FLEETFROG_PROJECTS_TOKEN to a token you create in Settings › Clients.",
  Conflict:
    "Check current records with locate. Replace only a current record of the same kind and use a fresh command ID for each change.",
  ProblemConflict:
    "That problem isn't in this project, it's already closed and can't be marked as fixed, or this command ID was used for a different change. Check it with problems, and use a fresh command ID for each change.",
  PlanLimitsDenied: "Plan limits need a token that can read sessions in all projects.",
  Denied:
    "Not found, or this token doesn't have access. Check any ID you gave, then what the token can do in Settings › Clients.",
  SearchTimeout:
    "That search took too long. Use a longer phrase, or narrow it with the filters this command has.",
  LibraryChecksumNeeded: "Give the SHA-256 checksum of every file.",
  LibraryFileMissing:
    "That file isn't in this version, or the hub no longer has it. Check the path against the version's files.",
  LibraryFileTooLarge:
    "A file is over the maximum upload size. An admin can raise it in Settings › Library.",
  LibraryFileUnexpected: "That file wasn't listed when the save started. Start a new save.",
  LibraryFolderNeedsProject:
    "Folders belong to a project, and this item has none, so give a project too. Nothing was changed.",
  LibraryFull:
    "The hub doesn't have enough free space. Tell the owner, because nothing else can be saved until there is.",
  LibraryItemArchived:
    "That item is already archived, with a different reason or replacement. Read it with library-read. To change them, restore it first.",
  LibraryItemMissing: "That item isn't in the Library, or this token can't see it.",
  LibraryUnavailable:
    "The hub can't reach the Library's files at the moment. Titles and details still work. Tell the owner if it continues.",
  LibraryUploadClosed:
    "This upload address no longer works. Repeat the same save with the same ID to get a new one.",
  LibraryUploadDamaged:
    "A file didn't match its size or checksum. If it changed on disk, start a new save with a new ID.",
  LibraryVersionMissing: "That version isn't in the Library. Check the item and version.",
  LocalFileExists: "That file already exists, so it wasn't replaced. Choose another folder.",
  LocalFileUnreadable: "That file or folder can't be read. Check the path.",
  LocalFileUnwritable: "That file can't be written. Check the folder and its free space.",
  LocalFolderLinked:
    "That folder is a link, so files would land somewhere else. Nothing was downloaded. Choose another folder.",
  LocalGitFolderRefused:
    "Some of this item's files belong in a .git folder, so it can't be downloaded as a folder. Nothing was downloaded. Its files still open in the dashboard.",
  SaveIdReused:
    "This save ID already belongs to a save with different files or details. Use a new ID.",
  NothingToSave: "There are no files to save there. Hidden files and links are left out.",
  Unavailable:
    "Could not confirm the result. Check the hub and retry with the same arguments and IDs.",
  ProjectNotVisible: "The project list is catching up. Retry with the same IDs.",
  ProjectMissing: "Project not found. Check the project ID.",
  LinkMissing: "Link not found. Check the link ID.",
  DuplicateLink: "This link already exists. Check the links before retrying.",
  CommandIdReused: "Use a new command ID for a different change.",
};

const mostProblems = 5;

const problemsIn = SchemaIssue.makeFormatterStandardSchemaV1({
  leafHook: (issue) => {
    if (issue._tag === "MissingKey") {
      return "Required";
    }

    return issue._tag === "UnexpectedKey"
      ? "Not an argument here"
      : SchemaIssue.defaultLeafHook(issue);
  },
});

export const invalid = (problems: readonly Problem[]) =>
  new Invalid({
    problems: Array.dedupeWith(problems, (one, other) => one.argument === other.argument).slice(
      0,
      mostProblems,
    ),
  });

export const invalidArguments = ({ issue }: Schema.SchemaError) =>
  invalid(
    problemsIn(issue).issues.map(({ path = [], message }) => ({
      argument: path.length === 0 ? null : path.map(String).join("."),
      message,
    })),
  );

export const internalError = {
  reason: "InternalError",
  message:
    "An internal error stopped the request. Check the hub and confirm any edit before retrying with the same IDs.",
};

type SpellArgument = (name: string) => string;

function describe(error: Exclude<ClientFailure, Unconfirmed>, spell: SpellArgument) {
  const reason = error._tag === "Rejected" ? error.rejection : error;

  if (reason._tag === "Invalid" && reason.problems.length > 0) {
    const problems = reason.problems.map(({ argument, message }) =>
      argument === null ? message : `${argument.replace(/^[^.]+/u, spell)}: ${message}`,
    );

    return { reason: reason._tag, message: `${problems.join(". ")}.` };
  }

  if (reason._tag === "NoAnswer") {
    return {
      reason: reason._tag,
      message: `The hub at ${reason.hub} didn't answer. If you asked about a lot, try fewer days or add a filter. Otherwise, check the address and that the hub is running.`,
    };
  }

  if (reason._tag === "UnreadableReply") {
    const message = "Couldn't read the hub's reply. Update fleetfrog-cli to match the hub.";

    return reason.change
      ? {
          reason: reason._tag,
          outcome: "Unknown",
          message:
            message +
            " Your change may have been saved. Confirm it before retrying with the same IDs.",
        }
      : { reason: reason._tag, message };
  }

  if (reason._tag === "RevisionConflict") {
    const { expected, actual } = reason;

    return {
      reason: reason._tag,
      expected,
      actual,
      message: `Expected revision ${expected}, found ${actual}. Read the latest version and retry.`,
    };
  }

  if (reason._tag === "LibraryVersionOutOfDate") {
    const { latest } = reason;

    return {
      reason: reason._tag,
      latest,
      message: `Someone saved a newer version. Read version ${latest}, bring your change up to date, then save with that expected version and a new ID.`,
    };
  }

  if (reason._tag === "LibraryItemMissing" && reason.archived) {
    return {
      reason: "LibraryItemArchived",
      message:
        "That item is archived, so it can't take a new version. Read it with library-read. Save to its replacement, or restore it first if it's still right.",
    };
  }

  if (reason._tag === "LibraryReplacementRefused") {
    return {
      reason: reason._tag,
      message:
        reason.because === "Archived"
          ? "The replacement is archived too. Read it with library-read and use the item that replaced it."
          : "The replacement isn't in the Library. Check its item ID, and wait until its first version is saved.",
    };
  }

  return {
    reason: reason._tag,
    ...("path" in reason && { path: reason.path }),
    ...("limit" in reason && { limit: reason.limit }),
    message: messages[reason._tag],
  };
}

export function clientFailure(error: ClientFailure, spell: SpellArgument = (name) => name) {
  if (error._tag !== "Unconfirmed") {
    return describe(error, spell);
  }

  const { retry, projectId, commandId, linkId } = error;

  return {
    ...describe(retry, spell),
    outcome: "Unknown",
    projectId,
    commandId,
    linkId,
    ...(retry._tag === "Denied" && {
      message: "Retry denied. Ask the owner to check whether the first change was saved.",
    }),
  };
}
