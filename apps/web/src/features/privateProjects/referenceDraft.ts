import { Schema } from "effect";
import { SecureRandom } from "effect/crypto";

import { ProjectReceipt } from "@fleetfrog/protocol/projects";

import type {
  ProjectCommand,
  ProjectReference,
  ReferenceTarget,
} from "@fleetfrog/protocol/projects";

export const kinds = {
  Folder: "Working folder",
  JiraBoard: "Jira board",
  SentryProject: "Sentry project",
  AwsAccount: "AWS account",
} satisfies Record<ReferenceTarget["_tag"], string>;

export const Kind = Schema.Literals(["Folder", "JiraBoard", "SentryProject", "AwsAccount"]);

export const Draft = Schema.Struct({
  editing: Schema.NullOr(
    Schema.Struct({ linkId: Schema.String, revision: ProjectReceipt.fields.revision }),
  ),
  kind: Kind,
  label: Schema.String,
  purpose: Schema.String,
  resource: Schema.String,
  environment: Schema.String,
  machineId: Schema.String,
  path: Schema.String,
  site: Schema.String,
  boardId: Schema.String,
  organization: Schema.String,
  projectId: Schema.String,
  accountId: Schema.String,
  region: Schema.String,
});
export type Draft = typeof Draft.Type;

export function draft(reference?: ProjectReference): Draft {
  const target = reference?.target;

  return {
    editing: reference ? { linkId: reference.linkId, revision: reference.revision } : null,
    kind: target?._tag ?? "Folder",
    label: reference?.label ?? "",
    purpose: reference?.purpose ?? "",
    resource: reference?.resource ?? "",
    environment: reference?.environment ?? "",
    machineId: "",
    path: "",
    site: "",
    boardId: "",
    organization: "",
    projectId: "",
    accountId: "",
    region: "",
    ...target,
  };
}

function targetOf(value: Draft): ReferenceTarget {
  const { kind, machineId, path, site, boardId, organization, projectId, accountId, region } =
    value;

  switch (kind) {
    case "Folder":
      return { _tag: kind, machineId, path };
    case "JiraBoard":
      return { _tag: kind, site, boardId };
    case "SentryProject":
      return { _tag: kind, organization, projectId };
    case "AwsAccount":
      return { _tag: kind, accountId, ...(region && { region }) };

    default: {
      const _exhaustive: never = kind;

      return _exhaustive;
    }
  }
}

export function saveReference(projectId: string, value: Draft): ProjectCommand {
  const { editing, label, purpose, resource, environment } = value;

  const common = {
    commandId: SecureRandom.uuidV4Unsafe(),
    projectId,
    label: label.trim(),
    purpose: purpose.trim(),
    target: targetOf(value),
    ...(resource.trim() && { resource: resource.trim() }),
    ...(environment.trim() && { environment: environment.trim() }),
  };

  return editing === null
    ? { _tag: "AddReference", ...common, linkId: SecureRandom.uuidV4Unsafe() }
    : { _tag: "EditReference", ...common, ...editing };
}
