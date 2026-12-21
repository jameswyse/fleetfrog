import { randomUUID } from "node:crypto";

import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { DirectoryReceipt, ProjectDirectory } from "@fleetfrog/protocol/dashboard/projectDirectory";
import { ProjectError } from "@fleetfrog/protocol/projects";

import { signedIn } from "./clientGrants.ts";
import { ProjectStore } from "./store.ts";

import type { HttpServerRequest } from "effect/http";

import type {
  DirectoryChange,
  DirectoryRead,
} from "@fleetfrog/protocol/dashboard/projectDirectory";
import type { UserId } from "@fleetfrog/protocol/domain/user";

const conflict = new ProjectError({ reason: "Conflict" });
const denied = new ProjectError({ reason: "Denied" });
const unavailable = new ProjectError({ reason: "Unavailable" });

export const readDirectory = Effect.fn("Directory.read")(function* (
  owner: UserId,
  since: number | null,
) {
  const sql = yield* SqlClient.SqlClient;

  const [row] = yield* sql`
    select directory_revision as revision,
      coalesce((select json_agg(g order by lower(g.name)) from
        (select id,name,color,icon,revision from directory_groups where owner=${owner}) g), '[]') as groups,
      coalesce((select json_agg(a) from
        (select project_id as "projectId", group_id as "groupId",icon,revision
         from project_appearance where owner=${owner}) a), '[]') as appearances
    from users where id=${owner} and directory_revision is distinct from ${since}::integer`;

  return row ? yield* Schema.decodeUnknownEffect(ProjectDirectory)(row) : null;
});

const changeDirectory = Effect.fn("Directory.change")(function* (
  owner: UserId,
  input: DirectoryChange,
) {
  const sql = yield* SqlClient.SqlClient;

  const [updated] =
    yield* sql`update users set directory_revision=directory_revision+1 where id=${owner}
    and ${input._tag === "DeleteGroup" ? sql`directory_revision=${input.directoryRevision}` : sql`true`}
    returning directory_revision as revision`;

  if (!updated) {
    return yield* conflict;
  }

  switch (input._tag) {
    case "DeleteGroup": {
      yield* sql`update project_appearance set group_id=null,revision=revision+1
        where owner=${owner} and group_id=${input.id}`;

      const [deleted] =
        yield* sql`delete from directory_groups where owner=${owner} and id=${input.id}
        and revision=${input.revision} returning id`;

      if (!deleted) {
        return yield* conflict;
      }

      break;
    }

    case "CreateGroup": {
      const { name, color, icon } = input;

      const [created] = yield* sql`insert into directory_groups (owner,id,name,color,icon)
      values (${owner},${randomUUID()},${name},${color},${icon}) on conflict do nothing returning id`;

      if (!created) {
        return yield* conflict;
      }

      break;
    }

    case "EditGroup": {
      const { name, color, icon, id, revision } = input;

      const [edited] =
        yield* sql`update directory_groups set name=${name},color=${color},icon=${icon},revision=revision+1
        where owner=${owner} and id=${id} and revision=${revision}
        and not exists (select 1 from directory_groups where owner=${owner} and id<>${id} and lower(name)=lower(${name})) returning id`;

      if (!edited) {
        return yield* conflict;
      }

      break;
    }

    case "SetAppearance": {
      const { projectId, groupId, icon, revision } = input;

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

export const forgetAppearance = Effect.fn("Directory.remove")(
  function* (owner: UserId, projectId: string) {
    const sql = yield* SqlClient.SqlClient;
    yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`select id from users where id=${owner} for no key update`;

        const [removed] =
          yield* sql`delete from project_appearance where owner=${owner} and project_id=${projectId} returning owner`;

        if (removed) {
          yield* sql`update users set directory_revision=directory_revision+1 where id=${owner}`;
        }
      }),
    );
  },
  Effect.catchTag("SqlError", () => Effect.fail(unavailable)),
);

export const manageDirectory = Effect.fnUntraced(
  function* (
    request: HttpServerRequest.HttpServerRequest,
    input: DirectoryChange | typeof DirectoryRead.Type,
  ) {
    if (request.headers.authorization !== undefined) {
      return yield* denied;
    }

    const owner = yield* signedIn(request);

    if ("since" in input) {
      return yield* readDirectory(owner, input.since);
    }

    const store = yield* ProjectStore;

    if (input._tag === "SetAppearance" && !(yield* store.exists(owner, input.projectId))) {
      return yield* conflict;
    }

    const sql = yield* SqlClient.SqlClient;

    const receipt = yield* sql.withTransaction(
      Effect.gen(function* () {
        if ((yield* signedIn(request, "write")) !== owner) {
          return yield* denied;
        }

        return yield* changeDirectory(owner, input);
      }),
    );

    if (input._tag === "SetAppearance" && !(yield* store.exists(owner, input.projectId))) {
      yield* forgetAppearance(owner, input.projectId);

      return yield* conflict;
    }

    return receipt;
  },
  Effect.catchTag(["SqlError", "SchemaError"], () => Effect.fail(unavailable)),
  Effect.withTracerEnabled(false),
);
