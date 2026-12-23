import { Schema } from "effect";

import type { ClientError } from "./OwnerClient.ts";

export const ClientFailure = Schema.Literals(["Denied", "Invalid", "Conflict", "Unavailable"]);

export function clientFailure(error: ClientError): typeof ClientFailure.Type {
  switch (error._tag) {
    case "Denied":
      return "Denied";
    case "InvalidSelection":
      return "Invalid";
    case "Conflict":
    case "CommandIdReused":
    case "DuplicateLink":
    case "LibraryItemMissing":
    case "LibraryVersionMissing":
    case "LinkMissing":
    case "ProjectMissing":
    case "RevisionConflict":
      return "Conflict";
    case "ConnectionFailed":
    case "ProjectsUnavailable":
    case "SearchTimeout":
    case "StorageUnavailable":
    case "ProjectNotVisible":
      return "Unavailable";

    default: {
      const _exhaustive: never = error;

      return _exhaustive;
    }
  }
}

const final: ReadonlyArray<string> = ["Denied", "LibraryItemMissing", "LibraryVersionMissing"];

export const isFinal = ({ _tag }: { readonly _tag: string }) => final.includes(_tag);
