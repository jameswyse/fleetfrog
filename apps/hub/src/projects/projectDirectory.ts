import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { Conflict } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { DirectoryReceipt, ProjectDirectory } from "@fleetfrog/protocol/dashboard/projectDirectory";

import { selectedProjectsExist } from "./projectAccess.ts";
import { ProjectStore } from "./projectStore.ts";

import type { DirectoryChange } from "@fleetfrog/protocol/dashboard/projectDirectory";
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
         from project_appearance where owner=${owner}) a), '[]') as appearances
    from users where id=${owner}`;

  return row ? yield* Schema.decodeUnknownEffect(ProjectDirectory)(row) : null;
});

const changeDirectory = Effect.fn("Directory.change")(function* (
  owner: UserId,
  input: DirectoryChange,
) {
  const sql = yield* SqlClient.SqlClient;

  const [updated] =
    yield* sql`update users set directory_revision=directory_revision+1 where id=${owner}
    returning directory_revision as revision`;

  switch (input._tag) {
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
      const { projectId, groupId, icon, revision } = input;

      if (!(yield* selectedProjectsExist(owner, [projectId]))) {
        return yield* conflict;
      }

      if (groupId !== null) {
        const [group] =
          yield* sql`select id from directory_groups where owner=${owner} and id=${groupId}`;

        if (!group) {
          return yield* conflict;
        }
      }

      const [saved] =
        revision === 0
          ? yield* sql`insert into project_appearance(owner,project_id,group_id,icon)
          values (${owner},${projectId},${groupId},${icon}) on conflict do nothing returning project_id`
          : yield* sql`update project_appearance set group_id=${groupId},icon=${icon},revision=revision+1
          where owner=${owner} and project_id=${projectId} and revision=${revision} returning project_id`;

      if (!saved) {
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
) {
  if (input._tag === "SetAppearance" || input._tag === "SaveGroup") {
    yield* ProjectStore.use((store) => store.available);
  }

  const sql = yield* SqlClient.SqlClient;

  return yield* sql.withTransaction(Effect.andThen(write, changeDirectory(owner, input)));
}, Effect.withTracerEnabled(false));
