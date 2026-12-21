import { createHash, randomBytes } from "node:crypto";

import { Effect, Redacted, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { ClientGrant } from "@fleetfrog/protocol/dashboard/clientGrants";
import { Conflict, Denied, InvalidSelection } from "@fleetfrog/protocol/dashboard/clientRpcs";

import { checkHistoryAccess } from "../history/manage.ts";
import { ProjectStore } from "./store.ts";

import type { GrantChange, ProjectSelection } from "@fleetfrog/protocol/dashboard/clientGrants";
import type { UserId } from "@fleetfrog/protocol/domain/user";

import type { Owner } from "./clientAuthentication.ts";

const conflict = new Conflict();
const denied = new Denied();
const decodeClients = Schema.decodeUnknownEffect(Schema.Array(ClientGrant));

export const hashGrant = (token: string) => createHash("sha256").update(token).digest("hex");

export const listGrants = Effect.fnUntraced(function* (owner: UserId, id?: string) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`select id,label,access,revision,history_read as "historyRead",
      coalesce(to_json(project_ids),'"all"'::json) as projects
    from project_grants where owner=${owner} ${id ? sql`and id=${id}` : sql``} order by id`.pipe(
    Effect.flatMap(decodeClients),
  );
});

const validateSelection = Effect.fnUntraced(function* (
  owner: UserId,
  projects: ProjectSelection,
  previous?: ProjectSelection,
) {
  if (projects === "all") {
    return null;
  }

  const existing = new Set(previous === "all" ? [] : previous);
  const store = yield* ProjectStore;
  yield* Effect.forEach(
    projects.filter((id) => !existing.has(id)),
    (id) => store.exists(owner, id).pipe(Effect.filterOrFail(Boolean, () => denied)),
    { concurrency: 4, discard: true },
  );

  return projects.toSorted();
});

export const issueGrant = Effect.fnUntraced(function* (
  { owner, write }: Owner,
  { id, label, access, projects }: Pick<ClientGrant, "id" | "label" | "access" | "projects">,
) {
  const sql = yield* SqlClient.SqlClient;
  const selected = yield* validateSelection(owner, projects);
  const token = randomBytes(32).toString("base64url");

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* write;

      const [created] =
        yield* sql`insert into project_grants (id,owner,token_hash,access,label,project_ids)
          values (${id},${owner},${hashGrant(token)},${access},${label},${selected}::text[])
          on conflict (owner, id) do nothing returning id`;

      if (!created) {
        return yield* conflict;
      }

      return { id, token: Redacted.make(token) };
    }),
  );
});

export const revokeGrant = Effect.fnUntraced(function* (
  { owner, write }: Owner,
  { id, revision }: Extract<GrantChange, { _tag: "Revoke" }>,
) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* write;

      const [removed] =
        yield* sql`delete from project_grants where owner=${owner} and id=${id} and revision=${revision} returning id`;

      if (!removed) {
        return yield* conflict;
      }

      return { id };
    }),
  );
});

export const updateGrant = Effect.fnUntraced(function* (
  { owner, write }: Owner,
  change: Extract<GrantChange, { _tag: "Update" }>,
) {
  const sql = yield* SqlClient.SqlClient;
  const [grant] = yield* listGrants(owner, change.id);

  if (!grant || grant.revision !== change.revision) {
    return yield* conflict;
  }

  if (grant.access === "edit" && change.projects !== "all") {
    return yield* new InvalidSelection();
  }

  const selected = yield* validateSelection(owner, change.projects, grant.projects);

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* write;

      if (change.historyRead) {
        yield* checkHistoryAccess();
      }

      const [updated] = yield* sql`update project_grants
        set label=${change.label},project_ids=${selected}::text[],history_read=${change.historyRead},revision=revision+1
        where owner=${owner} and id=${change.id} and revision=${change.revision}
        returning id`;

      if (!updated) {
        return yield* conflict;
      }

      return { id: change.id };
    }),
  );
});
