import { Schema } from "effect";
import { FilePen, FolderInput, Trash2 } from "lucide";

import { openInNewTab, type MenuAction, type MenuSections } from "#/ui/ContextMenu.ts";
import { Icon } from "#/ui/Icon.ts";
import { SessionId } from "@fleetfrog/protocol/domain/history";

import { sessionDestinations } from "./SessionChangeDialog.ts";

import type { Html } from "effect/ui/html";

import type { ListedSession } from "@fleetfrog/protocol/domain/history";
import type { ProjectSnapshot } from "@fleetfrog/protocol/projects";

export const SessionRequest = Schema.Struct({
  session: SessionId,
  action: Schema.Literals(["Files", "Move", "Delete"]),
});
export type SessionRequest = typeof SessionRequest.Type;

export const editedFilesLabel = "Edited files…";
export const deleteSessionLabel = "Delete session…";

export function moveSessionLabel(
  { startedBy, project }: Pick<ListedSession, "startedBy" | "project">,
  snapshot: ProjectSnapshot | null,
) {
  const followsItsStarter = startedBy?.kind === "subagent" && startedBy.session !== null;

  return followsItsStarter || sessionDestinations(snapshot, project).length === 0
    ? null
    : project === null
      ? "Move to a project…"
      : "Move to another project…";
}

export function sessionMenu<M>(
  h: Html.H<M>,
  item: ListedSession,
  options: {
    readonly href: string;
    readonly snapshot: ProjectSnapshot | null;
    readonly send: (request: SessionRequest) => M;
  },
): MenuSections<M> {
  const { href, snapshot, send } = options;
  const { session } = item;
  const move = moveSessionLabel(item, snapshot);

  const opening = (
    entry: Pick<MenuAction<M>, "label" | "icon" | "destructive">,
    action: SessionRequest["action"],
  ): MenuAction<M> => ({
    ...entry,
    kind: "action",
    opensDialog: true,
    onPick: send({ session, action }),
  });

  return [
    [openInNewTab(h, href)],
    [
      opening({ label: editedFilesLabel, icon: Icon(h, FilePen) }, "Files"),
      ...(move === null ? [] : [opening({ label: move, icon: Icon(h, FolderInput) }, "Move")]),
    ],
    [opening({ label: deleteSessionLabel, icon: Icon(h, Trash2), destructive: true }, "Delete")],
  ];
}
