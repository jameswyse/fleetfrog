import { Schema } from "effect";
import { SecureRandom } from "effect/crypto";

import { BuiltInGroup, withBuiltInGroup } from "./builtInGroup.ts";
import { Group, GroupSet } from "./groupCommands.ts";
import { GroupMember } from "./groupMembers.ts";

export const GroupDialog = Schema.TaggedUnion({
  Display: {},
  Manage: {},
  Edit: { group: Schema.NullOr(Group) },
});
export type GroupDialog = typeof GroupDialog.Type;

export const managingGroups = ({ hasGroups }: { hasGroups: boolean }): GroupDialog =>
  hasGroups ? { _tag: "Manage" } : { _tag: "Edit", group: null };

export const GroupSource = Schema.Struct({
  groups: Schema.Array(Group),
  members: Schema.Array(GroupMember),
  builtIn: Schema.optionalKey(BuiltInGroup),
  revision: Schema.optionalKey(Schema.Int),
});

const DraftGroup = Schema.Struct({ ...Group.fields, name: Schema.String });

export const GroupDraft = Schema.Struct({
  expected: GroupSet,
  revision: Schema.Int,
  groups: Schema.Array(DraftGroup),
  builtIn: Schema.NullOr(BuiltInGroup),
  members: GroupSet.fields.members,
  movedFrom: Schema.optionalKey(GroupSet.fields.members),
  deleted: Schema.Array(Schema.String),
  selected: Schema.NullOr(Schema.String),
  editing: Schema.Boolean,
  search: Schema.String,
});
export type GroupDraft = typeof GroupDraft.Type;

export function addGroup(draft: GroupDraft): GroupDraft {
  const id = SecureRandom.uuidV4Unsafe();

  return {
    ...draft,
    selected: id,
    editing: true,
    search: "",
    groups: [...draft.groups, { id, name: "", color: null, icon: null }],
  };
}

export function startGroups(source: typeof GroupSource.Type, dialog: GroupDialog): GroupDraft {
  const { groups, members, builtIn, revision } = source;

  const expected = {
    groups,
    members: Object.fromEntries(
      members.flatMap(({ id, groupId }) => (groupId === null ? [] : [[id, groupId]])),
    ),
    ...(builtIn && { sandboxesBefore: builtIn.before }),
  };

  const draft: GroupDraft = {
    expected,
    revision: revision ?? 0,
    groups: builtIn ? withBuiltInGroup(groups, builtIn) : groups,
    builtIn: builtIn ?? null,
    members: expected.members,
    deleted: [],
    selected: dialog._tag === "Edit" ? (dialog.group?.id ?? null) : (groups[0]?.id ?? null),
    editing: dialog._tag === "Edit",
    search: "",
  };

  return dialog._tag === "Edit" && dialog.group === null ? addGroup(draft) : draft;
}

export function pendingGroups(draft: GroupDraft) {
  const shown = draft.groups.filter((group) => !draft.deleted.includes(group.id));
  const index = shown.findIndex((group) => group.id === draft.builtIn?.group.id);

  const groups = shown
    .filter((group) => group.id !== draft.builtIn?.group.id)
    .map((group) => ({ ...group, name: group.name.trim() }));

  const names = new Map<string, string>();

  for (const group of groups) {
    const name = group.name.toLowerCase();

    const duplicate = names.get(name);

    if (!name || duplicate !== undefined) {
      return {
        error: !name
          ? "Enter a name for the group."
          : "Another group has that name. Choose a different one.",
        id:
          duplicate !== undefined &&
          draft.expected.groups.some(
            (original) => original.id === group.id && original.name.toLowerCase() === name,
          )
            ? duplicate
            : group.id,
      };
    }

    names.set(name, group.id);
  }

  const next: GroupSet = {
    groups,
    members: Object.fromEntries(
      Object.entries(draft.members).filter(([, groupId]) => !draft.deleted.includes(groupId)),
    ),
    ...(index >= 0 && { sandboxesBefore: shown[index + 1]?.id ?? null }),
  };

  return { next };
}
