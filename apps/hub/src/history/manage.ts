import { randomUUID } from "node:crypto";
import path from "node:path";

import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { HistorySources, PurgeReceipt, SourceReceipt } from "@fleetfrog/protocol/dashboard/history";
import { Count } from "@fleetfrog/protocol/domain/count";
import { ProjectError } from "@fleetfrog/protocol/projects";

import type { ManageHistory } from "@fleetfrog/protocol/dashboard/history";
import type { UserId } from "@fleetfrog/protocol/domain/user";
import type { ProjectSnapshot } from "@fleetfrog/protocol/projects";

const denied = new ProjectError({ reason: "Denied" });
const unavailable = new ProjectError({ reason: "Unavailable" });

const decodeSources = Schema.decodeUnknownEffect(HistorySources);

export const checkHistoryAccess = Effect.fnUntraced(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [enabled] = yield* sql`select 1 from history_access where not quarantined for share`;

  return yield* enabled ? Effect.void : Effect.fail(denied);
});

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

  const conflicts = copies.filter((copy) => copy.project !== project).map((copy) => copy.path);

  if (conflicts.includes(folder)) {
    return yield* denied;
  }

  const nested = conflicts.filter((other) => other.startsWith(folder + "/")).toSorted();
  const sql = yield* SqlClient.SqlClient;

  const [saved] = yield* sql`insert into history_sources(id,owner,machine,project,folder,conflicts)
    values(${randomUUID()},${owner},${machine},${project},${folder},array(select jsonb_array_elements_text(${JSON.stringify(nested)}::jsonb)))
    on conflict(owner,machine,project,folder) where active
    do update set conflicts=excluded.conflicts where history_sources.conflicts=excluded.conflicts
    returning id as source`.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(SourceReceipt))),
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

    case "PurgeCount": {
      const [row] = yield* sql`select count(*)::int as count from history_sessions
        where owner=${owner} and purged`;

      return yield* Schema.decodeUnknownEffect(Count)(row?.count);
    }

    case "Receipts":
      return yield* sql`select owner,session from history_sessions where owner=${owner} and purged order by session`.pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(PurgeReceipt))),
      );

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
