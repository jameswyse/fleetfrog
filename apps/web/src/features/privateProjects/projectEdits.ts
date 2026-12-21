import { SecureRandom } from "effect/crypto";

import { Edit, Page, closed, type Model, type Details } from "./directoryModel.ts";

import type { ClientError } from "#/rpc/OwnerClient.ts";
import type { DirectoryChange } from "@fleetfrog/protocol/dashboard/projectDirectory";
import type { ProjectCommand, ProjectReceipt, ProjectSnapshot } from "@fleetfrog/protocol/projects";

export function saved(snapshot: ProjectSnapshot | null, receipt: ProjectReceipt) {
  return snapshot?.projects.some(
    (p) => p.projectId === receipt.projectId && p.revision >= receipt.revision,
  )
    ? Edit.Saved()
    : Edit.Waiting({ receipt });
}

export function appearanceChange(
  page: Page,
  { icon, groupId }: typeof Details.Type,
  projectId: string,
): DirectoryChange | null {
  const original =
    page._tag === "Details"
      ? page.originalAppearance
      : page._tag === "Create" && !page.created
        ? { icon: null, groupId: null }
        : null;

  if (original && original.icon === icon && original.groupId === groupId) {
    return null;
  }

  return {
    _tag: "SetAppearance",
    projectId,
    icon,
    groupId,
    revision: page._tag === "Details" ? page.appearanceRevision : 0,
  };
}

export function projectChange(
  page: Page,
  projectId: string | null,
  name: string,
): ProjectCommand | null {
  const created = page._tag === "Create" ? page.created : undefined;

  const original =
    page._tag === "Details" && projectId
      ? { projectId, revision: page.revision, name: page.originalName }
      : created && { ...created.receipt, name: created.name };

  if (original?.name === name) {
    return null;
  }

  const commandId = SecureRandom.uuidV4Unsafe();

  return original
    ? {
        _tag: "Rename",
        commandId,
        projectId: original.projectId,
        name,
        revision: original.revision,
      }
    : { _tag: "Create", projectId: SecureRandom.uuidV4Unsafe(), commandId, name };
}

export function nextLink(projectId: string, keys: readonly string[]) {
  const [key, ...remaining] = keys;

  if (key === undefined) {
    return null;
  }

  const command: ProjectCommand = {
    _tag: "Link",
    projectId,
    commandId: SecureRandom.uuidV4Unsafe(),
    linkId: SecureRandom.uuidV4Unsafe(),
    key,
    purpose: "",
  };

  return { change: { ...closed, projectId, remaining, edit: Edit.Saving() }, command };
}

export function directoryFailure({ page, edit, pending, visit }: Model, error: ClientError) {
  const receipt = edit._tag === "Applying" ? edit.receipt : null;
  const conflict = error._tag === "Conflict";
  const changed = "The icon or group changed. Reopen the project to check the latest details.";
  const retry = { visit: visit + 1 };

  if (
    receipt &&
    pending?._tag === "Details" &&
    (page._tag === "Create" || page._tag === "Details")
  ) {
    const { name } = pending;

    const message = conflict
      ? changed
      : "The icon and group may not have saved. Check them and try again.";

    return {
      ...retry,
      page:
        page._tag === "Create"
          ? Page.Create({ ...page, created: { name, receipt } })
          : Page.Details({
              ...page,
              originalName: name,
              revision: receipt.revision,
              originalAppearance: null,
            }),
      edit: Edit.Problem({
        text: (page._tag === "Create" ? "Project created. " : "Name saved. ") + message,
      }),
    };
  }

  let text = "Couldn’t confirm this change. Reload to check whether it was saved.";

  if (pending?._tag === "Directory" && pending.change._tag === "DeleteGroup" && conflict) {
    text = "Project settings changed. Cancel and check the group before deleting it.";
  } else if (conflict) {
    text =
      page._tag === "Group"
        ? "A group with this name already exists or the settings changed. Check the name or reopen the latest settings."
        : changed;
  } else if (error._tag === "InvalidSelection") {
    text = "Check the name and icon and try again.";
  }

  return {
    ...retry,
    page: page._tag === "Details" ? Page.Details({ ...page, originalAppearance: null }) : page,
    edit: Edit.Problem({ text }),
  };
}

export function rejection(command: ProjectCommand, error: ClientError) {
  switch (error._tag) {
    case "Denied":
      return Edit.Denied({ saved: null });
    case "ProjectNotVisible":
      return Edit.Retryable({ command, reason: "ProjectNotVisible" });
    case "ProjectsUnavailable":
    case "StorageUnavailable":
    case "ConnectionFailed":
      return Edit.Retryable({ command, reason: "Unavailable" });
    case "InvalidSelection":
      return Edit.Invalid();
    case "ProjectMissing":
    case "LinkMissing":
    case "DuplicateLink":
    case "RevisionConflict":
    case "CommandIdReused":
    case "Conflict":
      return Edit.Conflict();

    default: {
      const _exhaustive: never = error;

      return _exhaustive;
    }
  }
}

export function revealProject({ reveal, pending }: Model) {
  const groupId =
    pending?._tag === "Details"
      ? pending.groupId
      : pending?.change._tag === "SetAppearance"
        ? pending.change.groupId
        : null;

  return { sequence: (reveal?.sequence ?? 0) + 1, groupId };
}
