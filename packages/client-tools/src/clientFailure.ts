import { Array, Schema, SchemaIssue } from "effect";

import {
  Conflict,
  Denied,
  EditRejection,
  SearchTimeout,
} from "@fleetfrog/protocol/dashboard/clientRpcs";
import {
  LibraryRefused,
  type LibraryUploadError,
} from "@fleetfrog/protocol/library/libraryChanges";
import {
  LibraryChecksumNeeded,
  LibraryFileMissing,
  LibraryFileTooLarge,
  LibraryFolderMissing,
  LibraryFolderNeedsProject,
  LibraryFolderTaken,
  LibraryAllowanceExceeded,
  LibraryFull,
  LibraryItemArchived,
  LibraryItemMissing,
  LibraryOnlyVersion,
  LibraryReplacementRefused,
  LibraryUnavailable,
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
export class AlertsDenied extends Schema.TaggedError<
  AlertsDenied,
  { readonly brand: unique symbol }
>()("AlertsDenied", {}) {}
export class PlanLimitsDenied extends Schema.TaggedError<
  PlanLimitsDenied,
  { readonly brand: unique symbol }
>()("PlanLimitsDenied", {}) {}
export class ProblemConflict extends Schema.TaggedError<
  ProblemConflict,
  { readonly brand: unique symbol }
>()("ProblemConflict", {}) {}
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

export class LocalGitFolderRefused extends Schema.TaggedError<
  LocalGitFolderRefused,
  { readonly brand: unique symbol }
>()("LocalGitFolderRefused", { path: Schema.String }) {}

export class SaveIdReused extends Schema.TaggedError<
  SaveIdReused,
  { readonly brand: unique symbol }
>()("SaveIdReused", {}) {}

const LibraryRefusal = Schema.Union([
  LibraryChecksumNeeded,
  LibraryFileMissing,
  LibraryFileTooLarge,
  LibraryFolderMissing,
  LibraryFolderNeedsProject,
  LibraryFolderTaken,
  LibraryAllowanceExceeded,
  LibraryFull,
  LibraryItemArchived,
  LibraryItemMissing,
  LibraryOnlyVersion,
  LibraryRefused,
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

export class ContainerControlFailed extends Schema.TaggedError<
  ContainerControlFailed,
  { readonly brand: unique symbol }
>()("ContainerControlFailed", {
  changed: Schema.Array(Schema.String),
  problem: Schema.String,
}) {}

export class ContainerLogsFailed extends Schema.TaggedError<
  ContainerLogsFailed,
  { readonly brand: unique symbol }
>()("ContainerLogsFailed", { problem: Schema.String }) {}

export type ClientFailure =
  | ContainerLogsFailed
  | ContainerControlFailed
  | Invalid
  | ActionChanged
  | InvalidAction
  | AlertsDenied
  | PlanLimitsDenied
  | ProblemConflict
  | Unavailable
  | NoAnswer
  | UnreadableReply
  | Conflict
  | Denied
  | SearchTimeout
  | LibraryRefusal
  | LibraryUploadError
  | LocalGitFolderRefused
  | SaveIdReused
  | Rejected
  | Unconfirmed;

const messages = {
  ActionChanged:
    "This changed since you read it. Read the settings again and review the difference before trying again.",
  Invalid: "Check the arguments against the command or tool description.",
  Conflict:
    "This changed since you read it. Read it again, and use a fresh command ID for each change.",
  ProblemConflict:
    "That problem isn't in this project, it's already closed and can't be marked as fixed, or this command ID was used for a different change. Check the list of problems, and use a fresh command ID for each change.",
  AlertsDenied: "Alerts need an admin's token that can change settings in all projects.",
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
  LibraryFolderMissing:
    "That folder isn't in this project. Check the current name in projects-find.",
  LibraryFolderTaken: "This project already has a folder with that name.",
  LibraryFolderNeedsProject:
    "Folders belong to a project, and this item has none, so give a project too. Nothing was changed.",
  LibraryAllowanceExceeded:
    "This save would exceed your Library allowance. Free space by deleting items permanently, or ask an admin to raise it.",
  LibraryFull:
    "The hub doesn't have enough free space. Tell the owner, because nothing else can be saved until there is.",
  LibraryItemArchived:
    "That item is already archived, with a different reason or replacement. To change them, restore it first.",
  LibraryItemMissing:
    "That item is missing or unavailable to this client. Check the ID with library-search.",
  LibraryRefused: "The Library couldn't make this change. Read the item again, then retry.",
  LibraryUnavailable:
    "The hub can't reach the Library's files at the moment. Titles and details still work. Tell the owner if it continues.",
  LibraryUploadClosed:
    "This upload address no longer works. Repeat the same save with the same ID to get a new one.",
  LibraryUploadDamaged:
    "A file didn't match its size or checksum. If it changed on disk, start a new save with a new ID.",
  LibraryOnlyVersion:
    "This is the only version left. To move the whole item to the Trash, omit version.",
  LibraryVersionMissing: "That version isn't in the Library. Check the item and version.",
  LocalGitFolderRefused:
    "Some of this item's files belong in a .git folder, so it can't be downloaded as a folder. Nothing was downloaded. Its files still open in the dashboard.",
  SaveIdReused:
    "This save ID already belongs to a save with different files or details. Use a new ID.",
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

function refusalMessage(reason: LibraryRefused["reason"]) {
  switch (reason._tag) {
    case "NeedsPlace":
      return "Nothing was saved. Choose a folder and retry with its id as in, or use project for an empty project. Check similar results with library-show. Update a file with id and version, or a folder kept together with in and version.";
    case "NameTaken":
      return reason.folder
        ? "A folder has this name. Use its id as in, or choose another name."
        : `A file has this name. Read ${reason.id} at version ${reason.version}. To update it, give id and version instead of a destination. Otherwise choose a different name.`;
    case "ChangedSince":
      return "These files or folders changed since that batch. Review their history before organising them again.";
    case "DeletedSince":
      return "You can't undo this change because a file, folder or version it affected no longer exists.";
    case "InAnotherProject":
      return `Nothing changed. Undo can't move items into another project. Check the destinations and preview only the moves you want in library-organize with id and "in": to.folder. Replace "move" with "restore" for items in the Trash or "unarchive" for archived items. Ask the person first if the preview lists new readers.`;
    case "OutOfDate":
      return "Nothing was saved. Read the newer versions listed here, include their changes and retry with a new save ID.";
    case "NeedsAgreement":
      return `Ask before you ${reason.to}. Only set agreed if the person agreed.`;
    case "OneFileOnly":
      return "That item is one file, so a new version can only have one. Nothing was saved. To keep several files together, save them as a new item.";
    case "FileNeedsFolder":
      return "Only folders can go at the top level. Choose a folder for this file.";
    case "FolderGone":
      return "The original folder is gone. Choose a destination with in.";
    case "InsideItself":
      return "Choose a destination outside the folder you're moving.";
    case "KeptTogether":
      return "Folders kept together can't contain another folder kept together. Choose a different destination or change the settings.";
    case "NotFound":
      return "Check the ID and location with library-search.";
    case "NotInThisState":
      return "This change doesn't apply to that file or folder. Check its current settings, version and location.";
    case "OnlyVersion":
      return "That's the only version left. To trash the whole file or folder, leave out version.";
    case "ProjectFolder":
      return "A project's folder follows its project. You can't rename, move, archive, trash or keep it together. Choose a subfolder.";
    case "ReplacementRefused":
      return "Choose an active replacement or leave out replacement.";
    case "UnknownIcon":
      return `There's no icon named ${reason.icon}. Use actions-list with area icons and a name as target to find one.`;
    case "ValuesFull":
      return "This page's saved values are full. Remove a key or use a shorter value.";

    default: {
      const exhaustive: never = reason;

      return exhaustive;
    }
  }
}

function describe(error: Exclude<ClientFailure, Unconfirmed>, spell: SpellArgument) {
  const reason = error._tag === "Rejected" ? error.rejection : error;

  if (reason._tag === "Invalid" && reason.problems.length > 0) {
    const problems = reason.problems.map(({ argument, message }) =>
      argument === null ? message : `${argument.replace(/^[^.]+/u, spell)}: ${message}`,
    );

    return { reason: reason._tag, message: `${problems.join(". ")}.` };
  }

  if (reason._tag === "ContainerLogsFailed") {
    return { reason: reason._tag, message: reason.problem };
  }

  if (reason._tag === "ContainerControlFailed") {
    const { changed, problem } = reason;

    return {
      reason: reason._tag,
      message: changed.length ? "Changed " + changed.join(", ") + ". " + problem : problem,
      changed,
      problem,
    };
  }

  if (reason._tag === "InvalidAction") {
    return { reason: reason.unavailable ? "Unavailable" : reason._tag, message: reason.reason };
  }

  if (reason._tag === "NoAnswer") {
    return {
      reason: reason._tag,
      message: `The hub at ${reason.hub} didn't answer. If you asked about a lot, try fewer days or add a filter. Otherwise, check the address and that the hub is running.`,
    };
  }

  if (reason._tag === "UnreadableReply") {
    const message = "Couldn't read the hub's reply. Update fleetfrog to match the hub.";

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
        "That item is archived, so it can't take a new version. Save to its replacement, or restore it first if it's still right.",
    };
  }

  if (reason._tag === "LibraryRefused") {
    const { _tag, ...details } = reason.reason;
    const step = reason.step;
    const message = refusalMessage(reason.reason);

    if (reason.reason._tag === "NeedsPlace") {
      return {
        reason: _tag,
        message,
        folders: reason.reason.folders.map(({ id, project, ...folder }) => ({
          ...folder,
          ...(id === project ? { project } : { id }),
        })),
        similar: reason.reason.similar.map(({ item, title, ...found }) => ({
          id: item,
          name: title,
          ...found,
        })),
      };
    }

    return {
      reason: _tag,
      ...details,
      ...(step !== undefined && { step }),
      message: step === undefined ? message : `Step ${step + 1} failed. ${message}`,
    };
  }

  if (reason._tag === "LibraryReplacementRefused") {
    return {
      reason: reason._tag,
      message:
        reason.because === "Archived"
          ? "The replacement is archived. Choose an active Library item or leave out the replacement."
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
