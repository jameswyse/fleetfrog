import { Schema } from "effect";
import { SecureRandom } from "effect/crypto";

import { ProjectReceipt, ReferenceTarget } from "@fleetfrog/protocol/projects";

import { serviceTarget } from "./destinations.ts";

import type { ProjectCommand, ProjectReference } from "@fleetfrog/protocol/projects";

const Kind = Schema.Literals(["Folder", "Jira", "SentryProject", "AwsAccount"]);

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
  jiraUrl: Schema.String,
  organization: Schema.String,
  projectId: Schema.String,
  accountId: Schema.String,
  region: Schema.String,
});
export type Draft = typeof Draft.Type;

export function serviceKind(target: Exclude<ReferenceTarget, { _tag: "Folder" }>) {
  return target._tag === "JiraProject" || target._tag === "JiraBoard" ? "Jira" : target._tag;
}

export function draft(reference?: ProjectReference): Draft {
  const target = reference?.target;

  return {
    editing: reference ? { linkId: reference.linkId, revision: reference.revision } : null,
    kind: target && target._tag !== "Folder" ? serviceKind(target) : "Folder",
    label: reference?.label ?? "",
    purpose: reference?.purpose ?? "",
    resource: reference?.resource ?? "",
    environment: reference?.environment ?? "",
    machineId: "",
    path: "",
    jiraUrl:
      target?._tag === "JiraBoard" || target?._tag === "JiraProject"
        ? serviceTarget(target).href
        : "",
    organization: "",
    projectId: "",
    accountId: "",
    region: "",
    ...target,
  };
}

const jiraPattern = /^https:\/\/([a-z0-9.-]+)(\/[^?#\s]*)(?:\?([^#\s]*))?(?:#[^\s]*)?$/iu;
const projectPath = /^\/browse\/([a-z][a-z0-9_]*)\/?$/iu;

const jiraView =
  /^\/jira\/(?:software|core|servicedesk)\/(?:c\/)?projects\/([a-z][a-z0-9_]*)(?:\/(.*))?$/iu;

const boardPath = /^boards(?:\/([0-9]+))?(?:\/|$)/iu;

export function jiraTarget(value: string) {
  const url = jiraPattern.exec(value.trim());

  if (!url) {
    return null;
  }

  const site = url[1]?.toLowerCase();
  const path = url[2] ?? "";
  const view = jiraView.exec(path);
  const board = boardPath.exec(view?.[2] ?? "");

  const boardId =
    path === "/secure/RapidBoard.jspa" ? new URLSearchParams(url[3]).get("rapidView") : board?.[1];

  const key = projectPath.exec(path)?.[1] ?? view?.[1];

  const target =
    key && !board
      ? { _tag: "JiraProject", site, key: key.toUpperCase() }
      : { _tag: "JiraBoard", site, boardId };

  return Schema.is(ReferenceTarget)(target) ? target : null;
}

function targetOf(value: Draft): ReferenceTarget | null {
  const { kind, machineId, path, jiraUrl, organization, projectId, accountId, region } = value;

  switch (kind) {
    case "Folder":
      return { _tag: kind, machineId, path };
    case "Jira":
      return jiraTarget(jiraUrl);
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

export function saveReference(projectId: string, value: Draft): ProjectCommand | null {
  const { editing, label, purpose, resource, environment } = value;

  const target = targetOf(value);

  if (!target) {
    return null;
  }

  const common = {
    commandId: SecureRandom.uuidV4Unsafe(),
    projectId,
    label: label.trim(),
    purpose: purpose.trim(),
    target,
    ...(resource.trim() && { resource: resource.trim() }),
    ...(environment.trim() && { environment: environment.trim() }),
  };

  return editing === null
    ? { _tag: "AddReference", ...common, linkId: SecureRandom.uuidV4Unsafe() }
    : { _tag: "EditReference", ...common, ...editing };
}
