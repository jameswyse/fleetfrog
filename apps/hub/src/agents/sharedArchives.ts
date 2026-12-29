import { DateTime, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { MachineId } from "@fleetfrog/protocol/domain/machine";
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
        yield* sql`insert into shared_archives (id, run_id, source_machine_id, source_machine, share, record_json, archived_at)
        select ${record.id},${run.runId},machine_id,machine_name,${record.share},${encoded},${DateTime.formatIso(record.archivedAt)}
        from action_runs where id = ${run.runId} and machine_id=${run.machineId} and status in ('Queued','Running')
        and request_json::json ->> '_tag' = 'ShareArchive' and path = ${record.originalPath}
        and request_json::json ->> 'fingerprint' = ${record.review.fingerprint}
        and not exists(select 1 from shared_archives where share <> ${record.share})
        on conflict do nothing returning id`;

      return registered.length === 1;
    }),
  );
});

const records = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      source_machine_id: MachineId,
      source_machine: Schema.String,
      record_json: JsonColumn(SharedRecord),
    }),
  ),
);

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

    const rows =
      path === ""
        ? yield* sql`select source_machine_id,source_machine,record_json from shared_archives where share = ${result.share} order by archived_at desc`.pipe(
            Effect.flatMap(records),
          )
        : [];

    return {
      _tag: "Available",
      share: result.share,
      review: result.review,
      entries: rows.map((row) => ({
        record: row.record_json,
        sourceId: row.source_machine_id,
        sourceName: row.source_machine,
      })),
    } satisfies SharedArchivePage;
  });
});
