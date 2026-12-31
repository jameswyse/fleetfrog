import { DateTime, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import { SharedRecord, type SharedArchivePage } from "@fleetfrog/protocol/domain/sharedArchive";

import { JsonColumn } from "../persistence/database.ts";
import { InspectionRequests } from "./inspectionRequests.ts";

const encodeSharedRecord = Schema.encodeSync(Schema.fromJsonString(SharedRecord));

export const registerArchive = Effect.fn("registerArchive")(function* (
  sql: SqlClient.SqlClient,
  run: { readonly runId: string; readonly machineId: MachineId },
  record: SharedRecord,
) {
  const encoded = encodeSharedRecord(record);

  return yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* sql`lock table shared_archives in share row exclusive mode`;

      const registered =
        yield* sql`insert into shared_archives (id, run_id, source_machine_id, source_machine, share, record_json, archived_at, repository_key)
        select ${record.id},${run.runId},machine_id,machine_name,${record.share},${encoded},${DateTime.formatIso(record.archivedAt)}, repository_key
        from action_runs where id = ${run.runId} and machine_id=${run.machineId} and status in ('Queued','Running')
        and request_json::json ->> '_tag' = 'ShareArchive' and path = ${record.originalPath}
        and request_json::json ->> 'fingerprint' = ${record.review.fingerprint}
        and not exists(select 1 from shared_archives where share <> ${record.share})
        on conflict do nothing returning id`;

      return registered.length === 1;
    }),
  );
});

const sources = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      source_machine_id: MachineId,
      missing_source_path: Schema.NullOr(Schema.String),
    }),
  ),
);

export const deletingArchiveSources = Effect.fn("deletingArchiveSources")(function* (
  sql: SqlClient.SqlClient,
) {
  const rows = yield* sql`select distinct a.source_machine_id,
      case when m.id is null then r.path end as missing_source_path
    from action_runs r
    join shared_archives a on a.id = r.request_json::json -> 'record' ->> 'id'
    left join machines m on m.id = a.source_machine_id
    where r.status in ('Queued','Running') and r.request_json::json ->> '_tag' = 'DeleteArchive'`.pipe(
    Effect.flatMap(sources),
  );

  return (machineId: MachineId, checkoutPath?: string) =>
    rows.some(
      (row) => row.source_machine_id === machineId || row.missing_source_path === checkoutPath,
    );
});

const records = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      source_machine_id: MachineId,
      source_machine: Schema.String,
      record_json: JsonColumn(SharedRecord),
      repository_key: Schema.NullOr(RepositoryKey),
      deleting: Schema.Boolean,
    }),
  ),
);

export const archiveEntries = Effect.fn("archiveEntries")(function* (sql: SqlClient.SqlClient) {
  const rows = yield* sql`select a.source_machine_id, a.source_machine, a.record_json,
      a.deletion_run_id is not null or exists (
        select 1 from action_runs r where r.status in ('Queued','Running')
          and r.request_json::json ->> '_tag' = 'DeleteArchive'
          and r.request_json::json -> 'record' ->> 'id' = a.id
      ) as deleting, a.repository_key
    from shared_archives a
    order by a.archived_at desc`.pipe(Effect.flatMap(records));

  return rows.map((row) => ({
    record: row.record_json,
    sourceId: row.source_machine_id,
    sourceName: row.source_machine,
    ...(row.repository_key && { repositoryKey: row.repository_key }),
    ...(row.deleting && { deleting: true }),
  }));
});

export const beginArchiveDeletion = Effect.fn("beginArchiveDeletion")(function* (
  sql: SqlClient.SqlClient,
  machineId: MachineId,
  runId: string,
) {
  const changed = yield* sql`update shared_archives a set deletion_run_id = r.id
    from action_runs r where r.id = ${runId} and r.machine_id = ${machineId}
    and r.status in ('Queued','Running') and r.request_json::json ->> '_tag' = 'DeleteArchive'
    and r.request_json::jsonb -> 'record' = a.record_json::jsonb returning a.id`;

  return changed.length === 1;
});

export const inspectSharedArchive = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const inspections = yield* InspectionRequests;

  return Effect.fn("inspectSharedArchive")(function* ({
    machineId,
    path,
  }: {
    readonly machineId: MachineId;
    readonly path: string;
  }) {
    const result = yield* inspections.shared(machineId, path);

    if (result._tag === "Failed") {
      return result;
    }

    const other =
      yield* sql`select share from shared_archives where share <> ${result.share} limit 1`;

    if (other.length > 0) {
      return {
        _tag: "Failed",
        message: "The shared archive is offline. Mount the same folder on every machine.",
      } as const;
    }

    return {
      _tag: "Available",
      share: result.share,
      review: result.review,
      entries: path === "" ? yield* archiveEntries(sql) : [],
    } satisfies SharedArchivePage;
  });
});
