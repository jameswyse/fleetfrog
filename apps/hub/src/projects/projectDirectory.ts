import { Array, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { Conflict } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { DirectoryReceipt, ProjectDirectory } from "@fleetfrog/protocol/dashboard/projectDirectory";

import { traceDatabase } from "../hubTracing.ts";
import { fromEarlierDashboard, knownIcon } from "../icons/iconPictures.ts";
import { selectedProjectsExist } from "./projectAccess.ts";
import { ProjectStore } from "./projectStore.ts";
import { saveAppearance } from "./saveAppearance.ts";

import type {
  DirectoryChange,
  DirectoryGroup,
} from "@fleetfrog/protocol/dashboard/projectDirectory";
import type { UserId } from "@fleetfrog/protocol/domain/user";

import type { Owner } from "../client/clientAuthenticationLive.ts";

const conflict = new Conflict();

export const readDirectory = Effect.fn("Directory.read")(function* (owner: UserId) {
  const sql = yield* SqlClient.SqlClient;

  const [row] = yield* sql`
    select directory_revision as revision,
      coalesce((select json_agg(
          json_build_object('id',id,'name',name,'color',color,'icon',icon) order by position
        ) from directory_groups where owner=${owner}), '[]') as groups,
      coalesce((select json_agg(a) from
        (select project_id as "projectId", group_id as "groupId",icon,revision
         from project_appearance where owner=${owner} order by project_id) a), '[]') as appearances
    from users where id=${owner}`;

  return row ? yield* Schema.decodeUnknownEffect(ProjectDirectory)(row) : null;
});

function restoreIcons(input: DirectoryChange, directory: ProjectDirectory | null): DirectoryChange {
  const groupIcon = (group: DirectoryGroup) =>
    fromEarlierDashboard(group, directory?.groups.find(({ id }) => id === group.id)?.icon);

  switch (input._tag) {
    case "SaveGroups":
      return { ...input, groups: input.groups.map(groupIcon) };
    case "SaveGroup":
      return { ...input, group: groupIcon(input.group) };
    case "SetAppearance":
      return fromEarlierDashboard(
        input,
        directory?.appearances.find(({ projectId }) => projectId === input.projectId)?.icon,
      );
    case "ArrangeGroups":
    case "DeleteGroup":
      return input;

    default: {
      const exhaustive: never = input;

      return exhaustive;
    }
  }
}

export const changeDirectory = Effect.fn("Directory.change")(function* (
  owner: UserId,
  requested: DirectoryChange,
  legacyIcons = false,
) {
  const sql = yield* SqlClient.SqlClient;

  const [updated] =
    yield* sql`update users set directory_revision=directory_revision+1 where id=${owner}
    returning directory_revision as revision`;

  const input = legacyIcons ? restoreIcons(requested, yield* readDirectory(owner)) : requested;

  const groupsToCheck =
    input._tag === "SaveGroups" ? input.groups : input._tag === "SaveGroup" ? [input.group] : [];

  for (const { id, icon } of groupsToCheck) {
    if (!knownIcon(icon)) {
      const [unchanged] =
        yield* sql`select 1 from directory_groups where owner=${owner} and id=${id} and icon=${icon}`;

      if (!unchanged) {
        return yield* conflict;
      }
    }
  }

  switch (input._tag) {
    case "SaveGroups": {
      const { groups, members, revision } = input;
      const ids = groups.map(({ id }) => id);
      const projects = Object.keys(members);

      if (
        updated?.revision !== revision + 1 ||
        new Set(ids).size !== groups.length ||
        new Set(groups.map(({ name }) => name.toLowerCase())).size !== groups.length ||
        Object.values(members).some((id) => id !== null && !ids.includes(id)) ||
        (projects.length > 0 && !(yield* selectedProjectsExist(owner, projects)))
      ) {
        return yield* conflict;
      }

      yield* sql`update project_appearance set group_id=null,revision=revision+1
        where owner=${owner} and group_id is not null and not group_id=any(${ids}::text[])`;
      yield* sql`delete from directory_groups where owner=${owner} and not id=any(${ids}::text[])`;
      yield* sql`update directory_groups set name=' '||id where owner=${owner}`;

      if (Array.isReadonlyArrayNonEmpty(groups)) {
        yield* sql`insert into directory_groups ${sql.insert(Array.map(groups, (group) => ({ owner, ...group })))}
          on conflict (owner,id) do update set name=excluded.name,color=excluded.color,
            icon=excluded.icon,position=excluded.position`;
      }

      yield* sql`insert into project_appearance (owner,project_id,group_id)
        select ${owner},key,value from jsonb_each_text(${JSON.stringify(members)}::jsonb)
        on conflict (owner,project_id) do update
        set group_id=excluded.group_id,revision=project_appearance.revision+1
        where project_appearance.group_id is distinct from excluded.group_id`;

      break;
    }

    case "SaveGroup": {
      const { group, projects } = input;
      const { id, name } = group;

      const [taken] = yield* sql`select 1 from directory_groups
        where owner=${owner} and id<>${id} and lower(name)=lower(${name})`;

      if (taken) {
        return yield* conflict;
      }

      yield* sql`insert into directory_groups ${sql.insert({ owner, ...group })}
        on conflict (owner,id) do update
        set name=excluded.name,color=excluded.color,icon=excluded.icon`;
      yield* sql`update project_appearance set group_id=null,revision=revision+1
        where owner=${owner} and group_id=${id} and not project_id=any(${projects}::text[])`;
      yield* sql`insert into project_appearance (owner,project_id,group_id)
        select owner,project_id,${id} from projects
        where owner=${owner} and saved is not null and project_id=any(${projects}::text[])
        for share
        on conflict (owner,project_id) do update
        set group_id=excluded.group_id,revision=project_appearance.revision+1
        where project_appearance.group_id is distinct from excluded.group_id`;

      break;
    }

    case "ArrangeGroups": {
      yield* sql`update directory_groups set position=arranged.position
        from (
          select id,row_number() over (
            order by array_position(${input.groupIds}::text[],id),position
          ) as position from directory_groups where owner=${owner}
        ) arranged
        where directory_groups.owner=${owner} and directory_groups.id=arranged.id`;

      break;
    }

    case "DeleteGroup": {
      const { groupId } = input;
      yield* sql`update project_appearance set group_id=null,revision=revision+1
        where owner=${owner} and group_id=${groupId}`;
      yield* sql`delete from directory_groups where owner=${owner} and id=${groupId}`;

      break;
    }

    case "SetAppearance": {
      if (
        !(yield* selectedProjectsExist(owner, [input.projectId])) ||
        !(yield* saveAppearance(sql, owner, input.projectId, input))
      ) {
        return yield* conflict;
      }

      break;
    }

    default: {
      const exhaustive: never = input;

      return exhaustive;
    }
  }

  return yield* Schema.decodeUnknownEffect(DirectoryReceipt)(updated);
});

export const manageDirectory = Effect.fnUntraced(function* (
  { owner, write }: Owner,
  input: DirectoryChange,
  legacyIcons = false,
) {
  if (input._tag === "SetAppearance" || input._tag === "SaveGroup" || input._tag === "SaveGroups") {
    yield* ProjectStore.use((store) => store.available);
  }

  const sql = yield* SqlClient.SqlClient;

  return yield* sql.withTransaction(
    Effect.andThen(write, changeDirectory(owner, input, legacyIcons)),
  );
}, traceDatabase);
