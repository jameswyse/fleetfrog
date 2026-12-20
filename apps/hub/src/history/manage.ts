import { randomUUID } from "node:crypto";
import path from "node:path";

import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { SourceId } from "@fleetfrog/protocol/agent/history";
import { SessionId } from "@fleetfrog/protocol/domain/history";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { ProjectError } from "@fleetfrog/protocol/projects";

import type { UserId } from "@fleetfrog/protocol/domain/user";
import type { ProjectSnapshot } from "@fleetfrog/protocol/projects";

const id = Schema.String.check(Schema.isUUID(), Schema.isLowercased());

export const ManageHistory = Schema.TaggedUnion({
  Approve: { project: id, machine: MachineId, folder: Schema.NonEmptyString },
  Stop: { source: SourceId },
  Permit: { grant: id, read: Schema.Boolean },
  Purge: { session: SessionId },
  Sources: {},
});
export type ManageHistory = typeof ManageHistory.Type;
const denied = new ProjectError({ reason: "Denied" });
const unavailable = new ProjectError({ reason: "Unavailable" });

const decodeSources = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      id: SourceId,
      project: id,
      machine: Schema.NullOr(MachineId),
      folder: Schema.String,
      active: Schema.Boolean,
    }),
  ),
);

export const checkHistoryAccess = Effect.fnUntraced(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [enabled] = yield* sql`select 1 from history_access where not quarantined for share`;

  return yield* enabled ? Effect.void : Effect.fail(denied);
});

export function folderConflicts(
  projects: ReadonlyArray<Pick<ProjectSnapshot["projects"][number], "projectId" | "references">>,
  machine: MachineId,
  project: string,
  folder: string,
) {
  return projects.flatMap((item) =>
    item.references.flatMap(({ target }) =>
      target._tag === "Folder" &&
      target.machineId === machine &&
      (item.projectId !== project || target.path !== folder)
        ? [target.path]
        : [],
    ),
  );
}

export const approveSource = Effect.fnUntraced(function* (
  owner: UserId,
  input: Extract<ManageHistory, { _tag: "Approve" }>,
  snapshot: ProjectSnapshot,
) {
  const { machine, folder, project } = input;

  const copies = snapshot.projects.flatMap((p) =>
    p.links.flatMap((link) =>
      link.copies
        .filter((copy) => copy.machineId === machine)
        .map((copy) => ({ project: p.projectId, path: path.posix.resolve(copy.path) })),
    ),
  );

  if (folder === "/" || !copies.some((copy) => copy.project === project && copy.path === folder)) {
    return yield* denied;
  }

  const conflicts = new Set([
    ...copies.filter((copy) => copy.project !== project).map((copy) => copy.path),
    ...folderConflicts(snapshot.projects, machine, project, folder),
  ]);

  if (conflicts.has(folder)) {
    return yield* denied;
  }

  const nested = [...conflicts].filter((other) => other.startsWith(folder + "/")).toSorted();
  const sql = yield* SqlClient.SqlClient;

  const [saved] = yield* sql`insert into history_sources(id,owner,machine,project,folder,conflicts)
    values(${randomUUID()},${owner},${machine},${project},${folder},array(select jsonb_array_elements_text(${JSON.stringify(nested)}::jsonb)))
    on conflict(owner,machine,project,folder) where active
    do update set conflicts=excluded.conflicts where history_sources.conflicts=excluded.conflicts
    returning id as source`.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ source: SourceId })))),
  );

  if (!saved) {
    return yield* new ProjectError({ reason: "Conflict" });
  }

  return saved;
});

export const manageHistory = Effect.fnUntraced(function* (
  owner: UserId,
  input: Exclude<ManageHistory, { _tag: "Approve" }>,
) {
  const sql = yield* SqlClient.SqlClient;

  switch (input._tag) {
    case "Permit": {
      const [updated] = yield* sql`update project_grants set history_read=${input.read}
      where id=${input.grant} and owner=${owner} returning id`;

      if (!updated) {
        return yield* denied;
      }

      return { grant: input.grant, read: input.read };
    }

    case "Stop": {
      const [stopped] = yield* sql`update history_sources set active=false
    where id=${input.source} and owner=${owner} returning id`;

      if (!stopped) {
        return yield* denied;
      }

      return { source: input.source };
    }

    case "Purge": {
      yield* sql`select purge_codex_session(${owner},${input.session})`;

      return { owner, session: input.session };
    }

    case "Sources":
      return yield* sql`select id,project,machine,folder,active and machine is not null as active from history_sources
   where owner=${owner}`.pipe(
        Effect.flatMap(decodeSources),
        Effect.catchTag("SchemaError", () => Effect.fail(unavailable)),
      );

    default: {
      const _exhaustive: never = input;

      return _exhaustive;
    }
  }
});
