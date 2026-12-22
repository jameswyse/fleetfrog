import { Schema } from "effect";

import {
  Conflict,
  Denied,
  EditRejection,
  SearchTimeout,
} from "@fleetfrog/protocol/dashboard/clientRpcs";
import { minSearchLength } from "@fleetfrog/protocol/domain/history";
import { ProjectCommand } from "@fleetfrog/protocol/projects";

export class Invalid extends Schema.TaggedError<Invalid, { readonly brand: unique symbol }>()(
  "Invalid",
  {},
) {}
export class SearchTooShort extends Schema.TaggedError<
  SearchTooShort,
  { readonly brand: unique symbol }
>()("SearchTooShort", {}) {}
export class PlanLimitsDenied extends Schema.TaggedError<
  PlanLimitsDenied,
  { readonly brand: unique symbol }
>()("PlanLimitsDenied", {}) {}
export class Configuration extends Schema.TaggedError<
  Configuration,
  { readonly brand: unique symbol }
>()("Configuration", {}) {}
export class Unavailable extends Schema.TaggedError<
  Unavailable,
  { readonly brand: unique symbol }
>()("Unavailable", {}) {}
export class Rejected extends Schema.TaggedError<Rejected, { readonly brand: unique symbol }>()(
  "Rejected",
  {
    rejection: EditRejection,
  },
) {}

const ids = ProjectCommand.cases.Link.fields;

export class Unconfirmed extends Schema.TaggedError<
  Unconfirmed,
  { readonly brand: unique symbol }
>()("Unconfirmed", {
  projectId: ids.projectId,
  commandId: ids.commandId,
  linkId: Schema.optionalKey(ids.linkId),
  retry: Schema.Union([Unavailable, Conflict, Denied, SearchTimeout, Rejected]),
}) {}

export type ClientFailure =
  | Invalid
  | SearchTooShort
  | PlanLimitsDenied
  | Configuration
  | Unavailable
  | Conflict
  | Denied
  | SearchTimeout
  | Rejected
  | Unconfirmed;

const messages = {
  Invalid: "Check the arguments against the command or tool description.",
  SearchTooShort: `Search text needs at least ${minSearchLength} characters.`,
  Configuration:
    "Set FLEETFROG_HUB_URL to the hub origin and FLEETFROG_PROJECTS_TOKEN to a client grant.",
  Conflict:
    "Check current records with locate. Replace only a current record of the same kind and use a fresh command ID for each change.",
  PlanLimitsDenied:
    "Access denied. Plan limits require a token that can read sessions in all projects.",
  Denied:
    "Access denied. In Settings › Clients, check the projects this token covers and whether it can make changes or read sessions.",
  SearchTimeout: "That search took too long. Try a longer or less common phrase.",
  Unavailable:
    "Could not confirm the result. Check the hub and retry with the same arguments and IDs.",
  ProjectNotVisible: "The project list is catching up. Retry with the same IDs.",
  ProjectMissing: "Project not found. Check the project ID.",
  LinkMissing: "Link not found. Check the link ID.",
  DuplicateLink: "This link already exists. Check the links before retrying.",
  CommandIdReused: "Use a new command ID for a different change.",
};

export const internalError = {
  reason: "InternalError",
  message:
    "An internal error stopped the request. Check the hub and confirm any edit before retrying with the same IDs.",
};

function describe(error: Exclude<ClientFailure, Unconfirmed>) {
  const reason = error._tag === "Rejected" ? error.rejection : error;

  if (reason._tag === "RevisionConflict") {
    const { expected, actual } = reason;

    return {
      reason: reason._tag,
      expected,
      actual,
      message: `Expected revision ${expected}, found ${actual}. Read the latest version and retry.`,
    };
  }

  return { reason: reason._tag, message: messages[reason._tag] };
}

export function clientFailure(error: ClientFailure) {
  if (error._tag !== "Unconfirmed") {
    return describe(error);
  }

  const { retry, projectId, commandId, linkId } = error;

  return {
    ...describe(retry),
    outcome: "Unknown",
    projectId,
    commandId,
    linkId,
    ...(retry._tag === "Denied" && {
      message: "Retry denied. Ask the owner to check whether the first change was saved.",
    }),
  };
}
