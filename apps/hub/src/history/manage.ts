import { randomUUID } from "node:crypto";
import path from "node:path";

import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { Conflict, Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { HistorySources, PurgeReceipt, SourceReceipt } from "@fleetfrog/protocol/dashboard/history";
import { Count } from "@fleetfrog/protocol/domain/count";
import { linkedFolders } from "@fleetfrog/protocol/projects";

import type { ManageHistory } from "@fleetfrog/protocol/dashboard/history";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";
import type { UserId } from "@fleetfrog/protocol/domain/user";
import type { ProjectSnapshot } from "@fleetfrog/protocol/projects";

const denied = new Denied();

const decodeSources = Schema.decodeUnknownEffect(HistorySources);

export const checkHistoryAccess = Effect.fnUntraced(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [enabled] = yield* sql`select 1 from history_access where not quarantined for share`;

  return yield* enabled ? Effect.void : Effect.fail(denied);
});

type Approval = Extract<ManageHistory, { _tag: "Approve" }>;

export function sourceExclusions(
  snapshot: ProjectSnapshot,
  machine: MachineId,
  { project, folder, repository }: Pick<Approval, "project" | "folder" | "repository">,
) {
  const conflicts = new Set<string>();
  let linked = false;

  for (const item of snapshot.projects) {
    for (const link of item.links) {
      for (const copy of link.copies) {
        if (copy.machineId !== machine) {
          continue;
        }

        const other = path.posix.resolve(copy.path);

        if (item.projectId === project) {
          linked ||= other === folder && link.key === repository;
        } else {
          conflicts.add(other);
        }
      }
    }

    for (const ref of linkedFolders(item)) {
      if (ref.machineId === machine && (ref.project !== project || ref.path !== folder)) {
        conflicts.add(ref.path);
      }
    }
  }

  return linked && folder !== "/" && !conflicts.has(folder) ? conflicts : null;
}

export const approveSource = Effect.fnUntraced(function* (
  owner: UserId,
  input: Approval,
  snapshot: ProjectSnapshot,
) {
  const { machine, folder, repository, project, tool } = input;
  const conflicts = sourceExclusions(snapshot, machine, input);

  if (!conflicts) {
    return yield* denied;
  }

  const exclusions = [...conflicts].toSorted();
  const sql = yield* SqlClient.SqlClient;

  const [saved] =
    yield* sql`insert into history_sources(id,owner,machine,project,folder,repository,tool,conflicts)
    values(${randomUUID()},${owner},${machine},${project},${folder},${repository},${tool},array(select jsonb_array_elements_text(${JSON.stringify(exclusions)}::jsonb)))
    on conflict(owner,machine,project,folder,tool) where active
    do update set conflicts=excluded.conflicts
    where history_sources.repository=excluded.repository and history_sources.conflicts=excluded.conflicts
    returning id as source`.pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(SourceReceipt))),
    );

  if (!saved) {
    return yield* new Conflict();
  }

  return saved;
});

export const permitHistory = Effect.fnUntraced(function* (
  owner: UserId,
  input: Extract<ManageHistory, { _tag: "Permit" }>,
) {
  const sql = yield* SqlClient.SqlClient;

  const [updated] =
    yield* sql`update project_grants set history_read=${input.read}, revision=revision+1
      where id=${input.grant} and owner=${owner} and (label is null or not ${input.read}) returning id`;

  if (!updated) {
    return yield* denied;
  }

  return { grant: input.grant, read: input.read };
});

export const stopSource = Effect.fnUntraced(function* (
  owner: UserId,
  input: Extract<ManageHistory, { _tag: "Stop" }>,
) {
  const sql = yield* SqlClient.SqlClient;

  const [stopped] = yield* sql`update history_sources set active=false
    where id=${input.source} and owner=${owner} returning id`;

  if (!stopped) {
    return yield* denied;
  }

  return { source: input.source };
});

export const moveSession = Effect.fnUntraced(function* (
  owner: UserId,
  input: Extract<ManageHistory, { _tag: "Move" }>,
) {
  const sql = yield* SqlClient.SqlClient;
  const { session, from, project } = input;

  const [moved] =
    yield* sql`update history_sessions set assigned_project=nullif(${project},project),
        previous_projects=array_remove(array_remove(array_append(previous_projects,assigned_project),null),${project})
        where owner=${owner} and session=${session} and not purged
        and coalesce(assigned_project,project) in (${from},${project}) returning session`;

  if (!moved) {
    return yield* new Conflict();
  }

  return { session, project };
});

export const purgeSession = Effect.fnUntraced(function* (
  owner: UserId,
  input: Extract<ManageHistory, { _tag: "Purge" }>,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`select purge_codex_session(${owner},${input.session})`;

  return { owner, session: input.session };
});

export const purgeCount = Effect.fnUntraced(function* (owner: UserId) {
  const sql = yield* SqlClient.SqlClient;

  const [row] = yield* sql`select count(*)::int as count from history_sessions
        where owner=${owner} and purged`;

  return yield* Schema.decodeUnknownEffect(Count)(row?.count);
});

export const listReceipts = Effect.fnUntraced(function* (owner: UserId) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`select owner,session from history_sessions where owner=${owner} and purged order by session`.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(PurgeReceipt))),
  );
});

export const listSources = Effect.fnUntraced(function* (owner: UserId) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`select id,project,machine,folder,repository,tool,active and machine is not null as active from history_sources
   where owner=${owner}`.pipe(Effect.flatMap(decodeSources));
});
