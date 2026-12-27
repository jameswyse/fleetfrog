import { Schema } from "effect";
import { UiSchema } from "effect/ui";

import { GroupSet } from "../groups/groupCommands.ts";
import { opensDialog, Page, Submission, type Snapshot } from "./directoryModel.ts";
import { groupOf } from "./projectMenu.ts";

export const openedFromList = { page: Page, projectId: Schema.optionalKey(Schema.String) };

export const ListEvents = UiSchema.TaggedEnum({
  PreviewedGroups: { groups: Schema.NullOr(GroupSet) },
  Opened: openedFromList,
  Submitted: { submission: Submission },
});

export const projectMove = {
  projectId: Schema.String,
  groupId: Schema.NullOr(Schema.String),
};

export const ListedChange = Schema.Struct({
  projectId: Schema.String,
  groupId: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
export type ListedChange = typeof ListedChange.Type;

export const changeInDialog = ({
  page,
  projectId,
}: {
  readonly page: Page;
  readonly projectId?: string;
}): ListedChange | null => (opensDialog(page) && projectId !== undefined ? { projectId } : null);

export function moveProject(snapshot: Snapshot, projectId: string, groupId: string | null) {
  const current = snapshot.directory.appearances.find((item) => item.projectId === projectId);

  return ListEvents.Submitted({
    submission: Submission.Directory({
      change: {
        _tag: "SetAppearance",
        projectId,
        icon: current?.icon ?? null,
        revision: current?.revision ?? 0,
        groupId,
      },
    }),
  });
}

export const wasRefused = (snapshot: Snapshot | null, { projectId, groupId }: ListedChange) =>
  groupId !== undefined && groupOf(snapshot, projectId) !== groupId;
