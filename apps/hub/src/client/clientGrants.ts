import { createHash, randomBytes } from "node:crypto";

import { Effect, Redacted, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { ClientGrant } from "@fleetfrog/protocol/dashboard/clientGrants";
import { Conflict, InvalidSelection } from "@fleetfrog/protocol/dashboard/clientRpcs";

import { AuditLog, decodeLabels, nameOf, requesterOf } from "../activity/auditLog.ts";
import { selectedProjectsExist } from "../projects/projectAccess.ts";
import { ProjectStore } from "../projects/projectStore.ts";

import type { GrantChange } from "@fleetfrog/protocol/dashboard/clientGrants";
import type { Role, UserId } from "@fleetfrog/protocol/domain/user";

import type { Owner } from "./clientAuthenticationLive.ts";

const conflict = new Conflict();

const decodeClients = Schema.decodeUnknownEffect(Schema.Array(ClientGrant));

export const hashGrant = (token: string) => createHash("sha256").update(token).digest("hex");

export const stillHasFleetAccess = (
  sql: SqlClient.SqlClient,
  owner: UserId,
  client: string,
  role: Role,
) =>
  sql`select 1 from project_grants g join users u on u.id=g.owner
    where g.owner=${owner} and g.id=${client} and g.fleet_actions
      and g.project_ids is null and u.role=${role} for share of g,u`.pipe(
    Effect.map((clients) => clients.length > 0),
  );

export const listGrants = Effect.fnUntraced(function* (owner: UserId, id?: string) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`select id,label,access,revision,history_read as "historyRead",
      container_control and containers_read and exists(select 1 from users where id=${owner} and role='admin') as "containerControl",
      container_cleanup and containers_read and exists(select 1 from users where id=${owner} and role='admin') as "containerCleanup",
      containers_read and exists(select 1 from users where id=${owner} and role='admin') as "containersRead",
      skills_edit as "skillsEdit",settings_write as "settingsWrite",fleet_actions as "fleetActions",
      coalesce(to_json(project_ids),'"all"'::json) as projects,
      case when resource is null then null
        else json_build_object('through',signed_in_through,'at',signed_in_at) end as "signedIn",
      to_json(last_used_at) as "lastUsedAt"
    from project_grants where owner=${owner} ${id ? sql`and id=${id}` : sql``} order by id`.pipe(
    Effect.flatMap(decodeClients),
  );
});

const validateSelection = Effect.fnUntraced(function* (owner: UserId, ids: readonly string[]) {
  if (ids.length && !(yield* selectedProjectsExist(owner, ids))) {
    return yield* new InvalidSelection();
  }

  return undefined;
});

export const saveGrant = Effect.fnUntraced(function* (
  caller: Owner,
  tokenHash: string,
  {
    id,
    label,
    access,
    projects,
    settingsWrite = false,
    fleetActions = false,
  }: Extract<GrantChange, { _tag: "IssueGrant" }>,
) {
  const { owner, write } = caller;
  const sql = yield* SqlClient.SqlClient;
  const audit = yield* AuditLog;

  if ((access === "edit" || settingsWrite || fleetActions) && projects !== "all") {
    return yield* new InvalidSelection();
  }

  if (projects !== "all") {
    yield* ProjectStore.use((store) => store.available);
  }

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* write;

      const selected = projects === "all" ? null : projects.toSorted();

      if (selected) {
        yield* validateSelection(owner, selected);
      }

      const [created] =
        yield* sql`insert into project_grants (id,owner,token_hash,access,label,project_ids,settings_write,fleet_actions)
          values (${id},${owner},${tokenHash},${access},${label},${selected}::text[],${settingsWrite},${fleetActions})
          on conflict do nothing returning id`;

      if (!created) {
        return yield* conflict;
      }

      yield* audit.recordForOwner({
        owner,
        by: requesterOf(caller),
        event: { _tag: "ClientConnected", through: "Token" },
        detail: {
          ...nameOf(label),
          ...(settingsWrite && { settingsAccess: true }),
          ...(fleetActions && { fleetAccess: true }),
        },
      });

      return { id };
    }),
  );
});

export const issueGrant = Effect.fnUntraced(function* (
  caller: Owner,
  change: Extract<GrantChange, { _tag: "IssueGrant" }>,
) {
  const token = randomBytes(32).toString("base64url");
  yield* saveGrant(caller, hashGrant(token), change);

  return { id: change.id, token: Redacted.make(token) };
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

type Update = Extract<GrantChange, { _tag: "Update" }>;

export const updateGrant = Effect.fnUntraced(function* (
  caller: Owner,
  change: Omit<Update, "label"> & { readonly label?: Update["label"] | undefined },
) {
  const { owner, write } = caller;
  const sql = yield* SqlClient.SqlClient;
  const audit = yield* AuditLog;

  const [grant] = yield* listGrants(owner, change.id);

  if (!grant || grant.revision !== change.revision) {
    return yield* conflict;
  }

  const containersRead =
    change.containersRead ?? (change.projects === "all" && grant.containersRead === true);

  const containerCleanup =
    change.containerCleanup ?? (containersRead && grant.containerCleanup === true);

  const containerControl =
    change.containerControl ?? (containersRead && grant.containerControl === true);

  if (
    ((containerControl || containerCleanup) && !containersRead) ||
    (containersRead && (caller.role !== "admin" || change.projects !== "all"))
  ) {
    return yield* new InvalidSelection();
  }

  const fleetActions =
    change.fleetActions ?? (change.projects === "all" && grant.fleetActions === true);

  const settingsWrite =
    change.settingsWrite ?? (change.projects === "all" && grant.settingsWrite === true);

  const skillsEdit = change.skillsEdit ?? (change.projects === "all" && grant.skillsEdit === true);

  if (
    (grant.access === "edit" || settingsWrite || fleetActions || skillsEdit) &&
    change.projects !== "all"
  ) {
    return yield* new InvalidSelection();
  }

  const previous = grant.projects === "all" ? null : grant.projects;
  const selected = change.projects === "all" ? null : change.projects.toSorted();
  const reselected = previous?.toSorted().join() !== selected?.join();
  const label = change.label ?? grant.label;
  const renamed = grant.label !== label;
  const sessionAccessChanged = grant.historyRead !== change.historyRead;
  const controlChanged = (grant.containerControl === true) !== containerControl;
  const cleanupChanged = (grant.containerCleanup === true) !== containerCleanup;
  const containersChanged = (grant.containersRead === true) !== containersRead;
  const fleetChanged = grant.fleetActions !== fleetActions;
  const skillsChanged = grant.skillsEdit !== skillsEdit;
  const settingsChanged = grant.settingsWrite !== settingsWrite;
  const added = selected?.filter((id) => !previous?.includes(id)) ?? [];

  if (added.length) {
    yield* ProjectStore.use((store) => store.available);
  }

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* write;

      const [updated] = yield* sql`update project_grants
        set label=${label},project_ids=${selected}::text[],history_read=${change.historyRead},containers_read=${containersRead},container_control=${containerControl},container_cleanup=${containerCleanup},skills_edit=${skillsEdit},settings_write=${settingsWrite},fleet_actions=${fleetActions},revision=revision+1
        where owner=${owner} and id=${change.id} and revision=${change.revision}
        and access=${grant.access} and project_ids is not distinct from ${previous}::text[]
        returning id`;

      if (!updated) {
        return yield* conflict;
      }

      yield* validateSelection(owner, added);

      if (
        renamed ||
        reselected ||
        sessionAccessChanged ||
        settingsChanged ||
        fleetChanged ||
        containersChanged ||
        cleanupChanged ||
        skillsChanged ||
        controlChanged
      ) {
        yield* audit.recordForOwner({
          owner,
          by: requesterOf(caller),
          event: { _tag: "ClientChanged" },
          detail: {
            ...nameOf(label),
            ...(renamed && grant.label !== null && { previousName: grant.label }),
            ...(reselected && { projectsChanged: true }),
            ...(sessionAccessChanged && { sessionAccess: change.historyRead }),
            ...(settingsChanged && { settingsAccess: settingsWrite }),
            ...(controlChanged && { containerControlAccess: containerControl }),
            ...(cleanupChanged && { containerCleanupAccess: containerCleanup }),
            ...(skillsChanged && { skillsAccess: skillsEdit }),
            ...(containersChanged && { containersAccess: containersRead }),
            ...(fleetChanged && { fleetAccess: fleetActions }),
          },
        });
      }

      return { id: change.id };
    }),
  );
});
