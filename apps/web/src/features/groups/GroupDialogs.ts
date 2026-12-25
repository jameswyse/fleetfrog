import { Schema } from "effect";

import { Group } from "./groupCommands.ts";
import { GroupEditor } from "./GroupEditor.ts";
import { ManageGroups } from "./ManageGroups.ts";

import type { Html } from "effect/ui/html";

import type { BuiltInGroup } from "./builtInGroup.ts";
import type { GroupMember, MemberKind } from "./groupMembers.ts";

export const GroupDialog = Schema.TaggedUnion({
  Manage: {},
  Edit: { group: Schema.NullOr(Group) },
});
export type GroupDialog = typeof GroupDialog.Type;

export const managingGroups = ({ hasGroups }: { hasGroups: boolean }): GroupDialog =>
  hasGroups ? { _tag: "Manage" } : { _tag: "Edit", group: null };

export function GroupDialogs<M>(
  h: Html.H<M>,
  options: {
    readonly dialog: GroupDialog | null;
    readonly kind: MemberKind;
    readonly groups: ReadonlyArray<Group>;
    readonly members: ReadonlyArray<GroupMember>;
    readonly builtIn?: BuiltInGroup | undefined;
    readonly finished: M;
    readonly closedEditor: M;
  },
) {
  const { dialog, builtIn, finished, closedEditor, ...props } = options;

  switch (dialog?._tag) {
    case undefined:
      return null;
    case "Manage":
      return ManageGroups(h, {
        key: "manage",
        props: { ...props, ...(builtIn && { builtIn }) },
        onEmit: { Closed: () => finished },
      });
    case "Edit":
      return GroupEditor(h, {
        key: dialog.group?.id ?? "new",
        props: { ...props, group: dialog.group },
        onEmit: { Closed: () => closedEditor, Deleted: () => finished },
      });

    default: {
      const _exhaustive: never = dialog;

      return _exhaustive;
    }
  }
}
