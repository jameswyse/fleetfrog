import { Equal, Schema } from "effect";

import { WriteRejected } from "#/rpc/Hub.ts";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import {
  RepositoryGroup,
  RepositoryGroupId,
  type RepositoryLayout,
} from "@fleetfrog/protocol/domain/repositoryLayout";

import { startGroups, type GroupDraft } from "../groups/groupDraft.ts";
import { deleteGroup, editGroup } from "./layoutChanges.ts";

import type { Repository } from "@fleetfrog/protocol/domain/fleet";

import type { GroupSet } from "../groups/groupCommands.ts";
import type { GroupMember } from "../groups/groupMembers.ts";

export const GroupOpening = Schema.Struct({
  id: RepositoryGroupId,
  name: Schema.NullOr(Schema.String),
  initialMembers: Schema.Array(RepositoryKey),
});

export const GroupChanges = Schema.Struct({
  expected: Schema.Array(RepositoryGroup),
  next: Schema.Array(RepositoryGroup),
  unconfirmed: Schema.optionalKey(Schema.Array(Schema.Array(RepositoryGroup))),
});

export function repositoryMembers(
  repositories: readonly Repository[],
  layout: RepositoryLayout,
): GroupMember[] {
  const pinned = new Set(layout.pinned);

  return repositories.map(({ key, label, identity }) => ({
    id: key,
    name: label,
    groupId: null,
    art: {
      _tag: "Repository",
      path: identity._tag === "Remote" ? identity.path : "No remote",
      pinned: pinned.has(key),
    },
  }));
}

export function startRepositoryGroups(
  layout: RepositoryLayout,
  opening?: typeof GroupOpening.Type,
): GroupDraft {
  const groups = layout.groups.map(({ id, name }) => ({ id, name, color: null, icon: null }));

  const members = Object.fromEntries(
    layout.groups.flatMap(({ id, repositories }) => repositories.map((key) => [key, id])),
  );

  const draft = startGroups({ groups, members: [] }, { _tag: "Display" });
  const expected = { groups, members };

  if (!opening) {
    return { ...draft, expected, members };
  }

  const { id, name, initialMembers } = opening;

  return {
    ...draft,
    expected,
    ...(name === null && { movedFrom: members }),
    selected: id,
    editing: true,
    groups: name === null ? [...groups, { id, name: "", color: null, icon: null }] : groups,
    members:
      name === null
        ? { ...members, ...Object.fromEntries(initialMembers.map((key) => [key, id])) }
        : members,
  };
}

export function repositoryGroups(set: GroupSet): RepositoryGroup[] {
  const byGroup = new Map<string, RepositoryKey[]>();

  for (const [key, id] of Object.entries(set.members)) {
    const list = byGroup.get(id) ?? [];
    list.push(RepositoryKey.make(key));
    byGroup.set(id, list);
  }

  return set.groups.map(({ id, name }) => ({
    id: RepositoryGroupId.make(id),
    name,
    repositories: byGroup.get(id) ?? [],
  }));
}

function mergeGroups(
  layout: RepositoryLayout,
  expected: readonly RepositoryGroup[],
  next: readonly RepositoryGroup[],
) {
  let updated = layout;

  for (const before of expected) {
    if (!next.some((group) => group.id === before.id)) {
      updated = deleteGroup(updated, before.id);
    }
  }

  for (const group of next) {
    const { id, name, repositories } = group;
    const before = expected.find((item) => item.id === id);

    if (Equal.equals(group, before)) {
      continue;
    }

    const existing = updated.groups.find((item) => item.id === id);

    if (before && !existing) {
      return new WriteRejected("MissingGroup");
    }

    const original = before?.repositories ?? existing?.repositories ?? [];
    updated = editGroup(updated, {
      id,
      name: before?.name === name && existing ? existing.name : name,
      members: repositories,
      added: repositories.filter((key) => !original.includes(key)),
      removed: original.filter((key) => !repositories.includes(key)),
    });
  }

  const names = updated.groups.map((group) => group.name.toLowerCase());

  if (new Set(names).size !== names.length) {
    return new WriteRejected("DuplicateName");
  }

  const order = next.map((group) => group.id);

  const original = expected.map((group) => group.id);
  const unchanged = original.filter((id) => order.includes(id));
  const added = order.filter((id) => !original.includes(id));

  if (Equal.equals(order, [...unchanged, ...added])) {
    return updated;
  }

  const ranked = new Map(order.map((id, i) => [id, i]));

  return {
    ...updated,
    groups: updated.groups.toSorted(
      (a, b) => (ranked.get(a.id) ?? Infinity) - (ranked.get(b.id) ?? Infinity),
    ),
  };
}

export function applyGroups(
  layout: RepositoryLayout,
  { expected, next, unconfirmed }: typeof GroupChanges.Type,
) {
  let baseline = expected;

  for (const attempt of unconfirmed ?? []) {
    const replay = mergeGroups(layout, baseline, attempt);

    if (!(replay instanceof WriteRejected) && Equal.equals(replay.groups, layout.groups)) {
      baseline = attempt;
    }
  }

  return mergeGroups(layout, baseline, next);
}
