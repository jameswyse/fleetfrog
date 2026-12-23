import { createHash, randomBytes } from "node:crypto";

import { Effect, Redacted, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { ClientGrant } from "@fleetfrog/protocol/dashboard/clientGrants";
import { Conflict, Denied, InvalidSelection } from "@fleetfrog/protocol/dashboard/clientRpcs";

import { AuditLog, decodeLabels, nameOf, requesterOf } from "../activity/auditLog.ts";
import { checkHistoryAccess } from "../history/manageHistory.ts";
import { selectedProjectsExist } from "../projects/projectAccess.ts";
import { ProjectStore } from "../projects/projectStore.ts";

import type { GrantChange } from "@fleetfrog/protocol/dashboard/clientGrants";
import type { UserId } from "@fleetfrog/protocol/domain/user";

import type { Owner } from "./clientAuthenticationLive.ts";

const conflict = new Conflict();
const denied = new Denied();

const decodeClients = Schema.decodeUnknownEffect(Schema.Array(ClientGrant));

export const hashGrant = (token: string) => createHash("sha256").update(token).digest("hex");

export const listGrants = Effect.fnUntraced(function* (owner: UserId, id?: string) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`select id,label,access,revision,history_read as "historyRead",
      coalesce(to_json(project_ids),'"all"'::json) as projects,
      case when resource is null then null
        else json_build_object('through',signed_in_through,'at',signed_in_at) end as "signedIn"
    from project_grants where owner=${owner} ${id ? sql`and id=${id}` : sql``} order by id`.pipe(
    Effect.flatMap(decodeClients),
  );
});

const validateSelection = Effect.fnUntraced(function* (owner: UserId, ids: readonly string[]) {
  if (ids.length && !(yield* selectedProjectsExist(owner, ids))) {
    return yield* denied;
  }

  return undefined;
});

export const issueGrant = Effect.fnUntraced(function* (
  caller: Owner,
  { id, label, access, projects }: Extract<GrantChange, { _tag: "IssueGrant" }>,
) {
  const { owner, write } = caller;
  const sql = yield* SqlClient.SqlClient;
  const audit = yield* AuditLog;

  if (access === "edit" && projects !== "all") {
    return yield* new InvalidSelection();
  }

  if (projects !== "all") {
    yield* ProjectStore.use((store) => store.available);
  }

  const token = randomBytes(32).toString("base64url");

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* write;

      const selected = projects === "all" ? null : projects.toSorted();

      if (selected) {
        yield* validateSelection(owner, selected);
      }

      const [created] =
        yield* sql`insert into project_grants (id,owner,token_hash,access,label,project_ids)
          values (${id},${owner},${hashGrant(token)},${access},${label},${selected}::text[])
          on conflict (owner, id) do nothing returning id`;

      if (!created) {
        return yield* conflict;
      }

      yield* audit.recordForOwner({
        owner,
        by: requesterOf(caller),
        event: { _tag: "ClientConnected", through: "Token" },
        detail: nameOf(label),
      });

      return { id, token: Redacted.make(token) };
    }),
  );
});

export const revokeGrant = Effect.fnUntraced(function* (
  caller: Owner,
  { id, revision }: Extract<GrantChange, { _tag: "Revoke" }>,
) {
  const { owner, write } = caller;
  const sql = yield* SqlClient.SqlClient;
  const audit = yield* AuditLog;

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* write;

      const [removed] =
        yield* sql`delete from project_grants where owner=${owner} and id=${id} and revision=${revision} returning label`.pipe(
          Effect.flatMap(decodeLabels),
        );

      if (!removed) {
        return yield* conflict;
      }

      yield* audit.recordForOwner({
        owner,
        by: requesterOf(caller),
        event: { _tag: "ClientRevoked", reason: "Owner" },
        detail: nameOf(removed.label),
      });

      return { id };
    }),
  );
});

export const updateGrant = Effect.fnUntraced(function* (
  caller: Owner,
  change: Extract<GrantChange, { _tag: "Update" }>,
) {
  const { owner, write } = caller;
  const sql = yield* SqlClient.SqlClient;
  const audit = yield* AuditLog;

  const [grant] = yield* listGrants(owner, change.id);

  if (!grant || grant.revision !== change.revision) {
    return yield* conflict;
  }

  if (grant.access === "edit" && change.projects !== "all") {
    return yield* new InvalidSelection();
  }

  const previous = grant.projects === "all" ? null : grant.projects;
  const selected = change.projects === "all" ? null : change.projects.toSorted();
  const reselected = previous?.toSorted().join() !== selected?.join();
  const renamed = grant.label !== change.label;
  const sessionAccessChanged = grant.historyRead !== change.historyRead;
  const added = selected?.filter((id) => !previous?.includes(id)) ?? [];

  if (added.length) {
    yield* ProjectStore.use((store) => store.available);
  }

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* write;

      if (change.historyRead) {
        yield* checkHistoryAccess();
      }

      const [updated] = yield* sql`update project_grants
        set label=${change.label},project_ids=${selected}::text[],history_read=${change.historyRead},revision=revision+1
        where owner=${owner} and id=${change.id} and revision=${change.revision}
        and access=${grant.access} and project_ids is not distinct from ${previous}::text[]
        returning id`;

      if (!updated) {
        return yield* conflict;
      }

      yield* validateSelection(owner, added);

      if (renamed || reselected || sessionAccessChanged) {
        yield* audit.recordForOwner({
          owner,
          by: requesterOf(caller),
          event: { _tag: "ClientChanged" },
          detail: {
            ...nameOf(change.label),
            ...(renamed && grant.label !== null && { previousName: grant.label }),
            ...(reselected && { projectsChanged: true }),
            ...(sessionAccessChanged && { sessionAccess: change.historyRead }),
          },
        });
      }

      return { id: change.id };
    }),
  );
});
