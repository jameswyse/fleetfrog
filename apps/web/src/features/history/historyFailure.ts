import { Schema } from "effect";

import type { ClientError } from "#/rpc/OwnerClient.ts";

export const HistoryFailure = Schema.Literals(["Denied", "Invalid", "Conflict", "Unavailable"]);

export function historyFailure(error: ClientError): typeof HistoryFailure.Type {
  switch (error._tag) {
    case "Denied":
      return "Denied";
    case "InvalidSelection":
      return "Invalid";
    case "Conflict":
    case "CommandIdReused":
    case "DuplicateLink":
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
