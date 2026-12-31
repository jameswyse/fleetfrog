import type { ClientError } from "#/rpc/OwnerClient.ts";
import type { LibraryRefusal } from "@fleetfrog/protocol/library/libraryChanges";
import type { FilesUnavailable } from "@fleetfrog/protocol/library/libraryItem";

export function describeFailure(error: { readonly _tag: string } | null, action: string) {
  if (error?._tag === "Denied") {
    return "Access denied. Check which account you're using.";
  }

  return error?._tag === "SearchTimeout"
    ? "That search took too long. Try a more distinctive word."
    : `Couldn’t ${action}. Check your connection and try again.`;
}

export function describeMissing(error: ClientError | null) {
  if (error?._tag === "LibraryItemMissing") {
    return "This item may have been deleted or saved under another account.";
  }

  return error?._tag === "LibraryVersionMissing"
    ? "This version is no longer available."
    : describeFailure(error, "load this item");
}

export const unavailableReasons = {
  NotFound: "FleetFrog can’t find the Library’s folder. Reconnect its storage",
  AnotherLibrary: "This folder belongs to another Library. Connect the right one",
  NotResponding: "The Library’s storage isn’t responding. Check that it’s online",
  Unreadable: "FleetFrog can’t read the Library’s folder. Check its permissions",
} satisfies Record<FilesUnavailable, string>;

export function refusal(reason: LibraryRefusal) {
  switch (reason._tag) {
    case "ChangedSince":
      return `Changed since the move: ${reason.entries.map((e) => e.name).join(", ")}. Check the folder and move them back individually.`;
    case "NameTaken":
      return `This folder already contains "${reason.name}". Choose a different name or location.`;
    case "InsideItself":
      return "Choose a location outside this folder.";
    case "KeptTogether":
      return `"${reason.name}" is already kept together. Choose another folder or turn off Keep together.`;
    case "FolderGone":
    case "FileNeedsFolder":
      return "Choose an available folder.";
    case "OutOfDate":
      return "A newer version is available. Open it before saving again.";
    case "NotFound":
    case "NotInThisState":
      return "This file or folder has changed. Refresh the Library and try again.";
    case "NeedsAgreement":
    case "NeedsPlace":
      return "Choose a folder for these files.";
    case "OneFileOnly":
      return "Choose one file to replace this version.";
    case "OnlyVersion":
      return "Move the file to Trash to remove its last version.";
    case "ProjectFolder":
      return "Manage this folder from Projects.";
    case "ReplacementRefused":
      return "Choose a different replacement.";
    case "ValuesFull":
      break;
  }

  return "Clear some saved page values and try again.";
}
