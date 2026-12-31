import { Effect, Schedule } from "effect";

import { formatBytes } from "#/ui/formatBytes.ts";
import { LibraryUploadClosed } from "@fleetfrog/protocol/library/libraryItem";

import { describeFailure, unavailableReasons, refusal as explain } from "../libraryFailure.ts";

import type { ClientError, OwnerClient } from "#/rpc/OwnerClient.ts";
import type { SaveToLibrary, LibraryUploadError } from "@fleetfrog/protocol/library/libraryChanges";
import type {
  LibraryAllowanceExceeded,
  LibraryChecksumNeeded,
  LibraryFileTooLarge,
  LibrarySave,
} from "@fleetfrog/protocol/library/libraryItem";

import type { FileUnreadable, UploadInterrupted, UploadRefused } from "./FileUpload.ts";

export type SaveRefusal =
  | ClientError
  | FileUnreadable
  | LibraryAllowanceExceeded
  | LibraryChecksumNeeded
  | LibraryFileTooLarge
  | LibraryUploadError
  | UploadInterrupted
  | UploadRefused;

export const reconnecting = Schedule.exponential("1 second").pipe(Schedule.upTo({ times: 6 }));

const passing: ReadonlySet<string> = new Set<SaveRefusal["_tag"]>([
  "ConnectionFailed",
  "StorageUnavailable",
  "UploadInterrupted",
]);

export const mayPass = ({ _tag }: { readonly _tag: string }) => passing.has(_tag);

export const startSave = Effect.fnUntraced(function* (
  api: OwnerClient["Service"],
  owner: string,
  input: LibrarySave,
) {
  const answer = yield* api.request(owner, (client) =>
    client("StartLibrarySave", input).pipe(
      Effect.catchTags({
        LibraryAllowanceExceeded: (refusal) => Effect.succeed(refusal),
        LibraryChecksumNeeded: (refusal) => Effect.succeed(refusal),
        LibraryFileTooLarge: (refusal) => Effect.succeed(refusal),
        LibraryFull: (refusal) => Effect.succeed(refusal),
        LibraryRefused: (refusal) => Effect.succeed(refusal),
        LibraryUnavailable: (refusal) => Effect.succeed(refusal),
        LibraryVersionOutOfDate: (refusal) => Effect.succeed(refusal),
      }),
    ),
  );

  return answer._tag === "Uploading" || answer._tag === "Saved" ? answer : yield* answer;
});

export const startUpload = Effect.fnUntraced(function* (
  api: OwnerClient["Service"],
  owner: string,
  input: SaveToLibrary,
) {
  const answer = yield* api.request(owner, (client) =>
    client("SaveToLibrary", input).pipe(
      Effect.catchTags({
        LibraryAllowanceExceeded: (v) => Effect.succeed(v),
        LibraryChecksumNeeded: (v) => Effect.succeed(v),
        LibraryFileTooLarge: (v) => Effect.succeed(v),
        LibraryFull: (v) => Effect.succeed(v),
        LibraryRefused: (v) => Effect.succeed(v),
        LibraryUnavailable: (v) => Effect.succeed(v),
      }),
    ),
  );

  if (answer._tag === "Uploading") {
    return answer;
  }

  if (answer._tag !== "Saved") {
    return yield* answer;
  }

  const item = input.keepTogether ? answer.folder?.id : answer.files[0]?.id;

  if (!item) {
    return yield* new LibraryUploadClosed();
  }

  return { ...answer, item };
});

export const cancelSave = (api: OwnerClient["Service"], owner: string, save: string) =>
  api
    .write(owner, ({ request }) => request((client) => client("CancelLibrarySave", { save })), {
      whenLate: "ignore",
    })
    .pipe(Effect.ignore({ log: "Debug" }));

export function describeRefusal(refusal: SaveRefusal) {
  if (refusal._tag === "LibraryFileTooLarge") {
    return `${refusal.path} is ${formatBytes(refusal.size)}. The maximum upload size is ${formatBytes(refusal.limit)}.`;
  }

  if (refusal._tag === "UploadRefused") {
    return refusal.status === 413
      ? `${refusal.path} is too large for this connection to the hub.`
      : `The server refused ${refusal.path} (HTTP ${refusal.status}).`;
  }

  if (refusal._tag === "LibraryAllowanceExceeded") {
    return "This save would exceed your Library allowance. Free space by deleting items permanently, or ask an admin to raise it.";
  }

  if (refusal._tag === "LibraryFull") {
    return "The Library’s storage is nearly full. Free some space, then try again.";
  }

  if (refusal._tag === "LibraryUnavailable") {
    return `${unavailableReasons[refusal.reason]} to save files.`;
  }

  if (refusal._tag === "FileUnreadable") {
    return `Couldn’t read ${refusal.path}. Remove it, then choose it again.`;
  }

  if (refusal._tag === "LibraryUploadDamaged") {
    return `${refusal.path} changed while it uploaded. Remove it, choose it again, then try again.`;
  }

  if (refusal._tag === "ProjectsUnavailable") {
    return "Projects aren’t available right now. Try again soon, or choose No project.";
  }

  if (refusal._tag === "LibraryVersionOutOfDate") {
    return `The latest version is now version ${refusal.latest}. Close this and check it before you add yours.`;
  }

  if (refusal._tag === "LibraryRefused" && refusal.reason._tag === "OneFileOnly") {
    return "This item is one file, so a new version can only have one. To keep several files together, add them as a new item.";
  }

  if (refusal._tag === "LibraryRefused") {
    return explain(refusal.reason);
  }

  if (refusal._tag === "LibraryItemMissing") {
    return refusal.archived
      ? "This item has been archived. Restore it, then try again."
      : "This item has been deleted. If it’s in the trash, restore it, then try again.";
  }

  return refusal._tag === "LibraryUploadClosed"
    ? "The upload timed out. Try again."
    : describeFailure(refusal, "save this item");
}
