import { Effect, Schema } from "effect";

import {
  DirectoryReceipt,
  type ProjectAppearance,
} from "@fleetfrog/protocol/dashboard/projectDirectory";

import { knownIcon } from "../icons/iconPictures.ts";

import type { SqlClient } from "effect/sql";

import type { UserId } from "@fleetfrog/protocol/domain/user";

export const saveAppearance = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  owner: UserId,
  projectId: string,
  { groupId, icon, revision }: ProjectAppearance,
) {
  if (!knownIcon(icon)) {
    const [unchanged] = yield* sql`select 1 from project_appearance where owner=${owner}
        and project_id=${projectId} and icon=${icon} for update`;

    if (!unchanged) {
      return false;
    }
  }

  if (groupId !== null) {
    const [group] =
      yield* sql`select id from directory_groups where owner=${owner} and id=${groupId}`;

    if (!group) {
      return false;
    }
  }

  const [saved] =
    revision === 0
      ? yield* sql`insert into project_appearance(owner,project_id,group_id,icon)
          values (${owner},${projectId},${groupId},${icon}) on conflict do nothing returning project_id`
      : yield* sql`update project_appearance set group_id=${groupId},icon=${icon},revision=revision+1
          where owner=${owner} and project_id=${projectId} and revision=${revision} returning project_id`;

  return saved !== undefined;
});

export const finishAppearance = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  owner: UserId,
  projectId: string,
  appearance: ProjectAppearance,
  outcome: "saved" | "replayed",
) {
  const { groupId, icon } = appearance;

  if (outcome === "saved" && !(yield* saveAppearance(sql, owner, projectId, appearance))) {
    return null;
  }

  const [directory] =
    outcome === "saved"
      ? yield* sql`update users set directory_revision=directory_revision+1 where id=${owner}
        returning directory_revision as revision`
      : yield* sql`select directory_revision as revision from users join project_appearance on owner=users.id
        where owner=${owner} and project_id=${projectId}
        and group_id is not distinct from ${groupId} and icon is not distinct from ${icon}`;

  return directory
    ? (yield* Schema.decodeUnknownEffect(DirectoryReceipt)(directory)).revision
    : null;
});
