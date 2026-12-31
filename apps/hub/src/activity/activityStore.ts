import { Array as Arr, Context, DateTime, Effect, Layer, Schema, Struct } from "effect";
import { SqlClient } from "effect/sql";

import { BatchNotFound } from "@fleetfrog/protocol/dashboard/rpcs";
import { ActionOutcome, ActionRequest, OutcomeKind } from "@fleetfrog/protocol/domain/action";
import {
  Actor,
  BatchId,
  BatchKind,
  batchTiers,
  BatchScope,
  RunId,
} from "@fleetfrog/protocol/domain/activity";
import {
  eventsForEveryone,
  eventsOfKinds,
  HubEvent,
  OwnerDetail,
} from "@fleetfrog/protocol/domain/hubEvent";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import { TrashId } from "@fleetfrog/protocol/domain/trash";
import { mayRun } from "@fleetfrog/protocol/domain/user";

import { JsonColumn } from "../persistence/database.ts";

import type { SqlError } from "effect/sql";

import type { CancelTarget } from "@fleetfrog/protocol/dashboard/rpcs";
import type {
  ActionBatch,
  ActionRun,
  ActivityEntry,
  ActivityFilter,
  ActivityPage,
  BatchDetail,
  RunCounts,
  RunState,
} from "@fleetfrog/protocol/domain/activity";
import type { Role, UserId } from "@fleetfrog/protocol/domain/user";

import type { StorageError } from "../persistence/storageFailure.ts";

const Timestamp = Schema.DateTimeUtcFromString;
const StatusColumn = Schema.Union([Schema.Literals(["Queued", "Running"]), OutcomeKind]);

const RunRow = Schema.Struct({
  id: RunId,
  batch_id: BatchId,
  machine_id: MachineId,
  machine_name: Schema.String,
  repository_key: Schema.NullOr(RepositoryKey),
  repository_name: Schema.String,
  path: Schema.String,
  request_json: JsonColumn(ActionRequest),
  status: StatusColumn,
  progress: Schema.NullOr(Schema.String),
  outcome_json: Schema.NullOr(JsonColumn(ActionOutcome)),
  started_at: Schema.NullOr(Timestamp),
  finished_at: Schema.NullOr(Timestamp),
});
type RunRow = typeof RunRow.Type;

const RunWithOutputRow = Schema.Struct({
  ...RunRow.fields,
  output_json: JsonColumn(Schema.Array(Schema.String)),
});

const BatchRow = Schema.Struct({
  id: BatchId,
  kind: BatchKind,
  scope_json: JsonColumn(BatchScope),
  requested_at: Timestamp,
  finished_at: Schema.NullOr(Timestamp),
  requested_by_json: Schema.NullOr(JsonColumn(Actor)),
  client_label: Schema.NullOr(Schema.String),
});
type BatchRow = typeof BatchRow.Type;

const CountRow = Schema.Struct({ batch_id: BatchId, status: StatusColumn, count: Schema.Int });
const MachineNameRow = Schema.Struct({ batch_id: BatchId, machine_name: Schema.String });

const EventRow = Schema.Struct({
  at: Timestamp,
  event_json: JsonColumn(HubEvent),
  actor_json: Schema.NullOr(JsonColumn(Actor)),
  detail_json: Schema.NullOr(JsonColumn(OwnerDetail)),
});

const RunTargetRow = Schema.Struct({
  id: RunId,
  machine_id: MachineId,
  request_json: JsonColumn(ActionRequest),
});

const decodeRuns = Schema.decodeUnknownEffect(Schema.Array(RunRow));
const decodeRunsWithOutput = Schema.decodeUnknownEffect(Schema.Array(RunWithOutputRow));
const decodeBatches = Schema.decodeUnknownEffect(Schema.Array(BatchRow));
const decodeCounts = Schema.decodeUnknownEffect(Schema.Array(CountRow));
const decodeMachineNames = Schema.decodeUnknownEffect(Schema.Array(MachineNameRow));
const decodeEvents = Schema.decodeUnknownEffect(Schema.Array(EventRow));
const decodeTargets = Schema.decodeUnknownEffect(Schema.Array(RunTargetRow));
const decodeTrashIds = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ id: TrashId })));
const encodeRequest = Schema.encodeSync(JsonColumn(ActionRequest));
const encodeOutcome = Schema.encodeSync(JsonColumn(ActionOutcome));
const encodeOutput = Schema.encodeSync(JsonColumn(Schema.Array(Schema.String)));
const encodeScope = Schema.encodeSync(JsonColumn(BatchScope));
const encodeActor = Schema.encodeSync(JsonColumn(Actor));

const activeStatuses = ["Queued", "Running"];
const latestRunDays = 30;

function runState(row: RunRow) {
  if (row.outcome_json !== null && row.finished_at !== null) {
    return {
      _tag: "Finished",
      startedAt: row.started_at,
      finishedAt: row.finished_at,
      outcome: row.outcome_json,
    } satisfies RunState;
  }

  return (
    row.status === "Running" && row.started_at !== null
      ? { _tag: "Running", startedAt: row.started_at, progress: row.progress }
      : { _tag: "Queued" }
  ) satisfies RunState;
}

function toRun(row: RunRow) {
  return {
    id: row.id,
    batchId: row.batch_id,
    machineId: row.machine_id,
    machineName: row.machine_name,
    repositoryKey: row.repository_key,
    repositoryName: row.repository_name,
    path: row.path,
    request: row.request_json,
    state: runState(row),
  };
}

const noRuns: RunCounts = {
  Queued: 0,
  Running: 0,
  Succeeded: 0,
  Failed: 0,
  Skipped: 0,
  Cancelled: 0,
  Interrupted: 0,
  MachineOffline: 0,
};

export interface NewRun {
  readonly id: RunId;
  readonly machineId: MachineId;
  readonly machineName: string;
  readonly repositoryKey: RepositoryKey | null;
  readonly repositoryName: string;
  readonly path: string;
  readonly request: ActionRequest;
  readonly outcome: ActionOutcome | null;
}

export interface ActivityReader {
  readonly userId: UserId | null;
  readonly role: Role;
}

export type RunReader = Pick<ActivityReader, "role"> & { readonly userId?: UserId | null };

export interface UnfinishedRun {
  readonly runId: RunId;
  readonly machineId: MachineId;
}

export class ActivityStore extends Context.Service<
  ActivityStore,
  {
    readonly createBatch: (batch: {
      readonly id: BatchId;
      readonly kind: BatchKind;
      readonly scope: BatchScope;
      readonly requestedAt: DateTime.Utc;
      readonly requestedBy: Actor;
      readonly clientLabel?: string;
      readonly runs: Arr.NonEmptyReadonlyArray<NewRun>;
    }) => Effect.Effect<boolean, StorageError>;
    readonly markStarted: (
      run: UnfinishedRun & { readonly at: DateTime.Utc },
    ) => Effect.Effect<boolean, StorageError>;
    readonly markProgress: (
      run: UnfinishedRun & { readonly line: string },
    ) => Effect.Effect<boolean, StorageError>;
    readonly markFinished: (
      run: UnfinishedRun & {
        readonly outcome: ActionOutcome;
        readonly output: ReadonlyArray<string>;
        readonly at: DateTime.Utc;
      },
    ) => Effect.Effect<boolean, StorageError>;
    readonly unfinished: (
      within:
        | { readonly _tag: "All" }
        | { readonly _tag: "Machine"; readonly machineId: MachineId }
        | CancelTarget,
    ) => Effect.Effect<
      ReadonlyArray<UnfinishedRun & { readonly request: ActionRequest }>,
      StorageError
    >;
    readonly activeBatches: (
      reader: RunReader,
    ) => Effect.Effect<ReadonlyArray<ActionBatch>, StorageError>;
    readonly activeRuns: (
      reader: RunReader,
    ) => Effect.Effect<ReadonlyArray<ActionRun>, StorageError>;
    readonly latestRuns: (
      reader: RunReader,
    ) => Effect.Effect<ReadonlyArray<ActionRun>, StorageError>;
    readonly triedToPurge: (
      ids: ReadonlyArray<TrashId>,
      since: DateTime.Utc,
    ) => Effect.Effect<ReadonlySet<TrashId>, StorageError>;
    readonly activity: (query: {
      readonly reader: ActivityReader;
      readonly filter: ActivityFilter;
      readonly limit: number;
      readonly before?: DateTime.Utc;
      readonly skipEvents?: number;
      readonly skipBatches?: number;
    }) => Effect.Effect<ActivityPage, StorageError>;
    readonly batch: (
      batchId: BatchId,
      reader: RunReader,
      includeOutput?: boolean,
    ) => Effect.Effect<BatchDetail, StorageError | BatchNotFound>;
    readonly prune: (cutoff: DateTime.Utc) => Effect.Effect<void, SqlError.SqlError>;
  }
>()("fleetfrog/ActivityStore") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const runColumns = sql.csv(Struct.keys(RunRow.fields));

      const batchesFor = ({ role }: RunReader) =>
        mayRun(role, "cleanup")
          ? sql`action_batches`
          : sql`(
              select * from action_batches as started
              where ${sql.in(
                "kind",
                BatchKind.literals.filter((kind) => mayRun(role, batchTiers[kind])),
              )}
                and (kind != 'Switch' or (
                  select bool_or(request_json::json ->> 'discardChanges' = 'true')
                  from action_runs where batch_id = started.id
                ) is not true)
            )`;

      const summarise = Effect.fnUntraced(function* (
        rows: ReadonlyArray<BatchRow>,
        reader: RunReader,
      ) {
        const ids = rows.map(({ id }) => id);

        const counts =
          ids.length === 0
            ? []
            : yield* sql`select batch_id, status, count(*)::int as count from action_runs where ${sql.in("batch_id", ids)} group by batch_id, status`.pipe(
                Effect.flatMap(decodeCounts),
              );

        const machines =
          ids.length === 0
            ? []
            : yield* sql`select batch_id, machine_name from action_runs where ${sql.in("batch_id", ids)} group by batch_id, machine_name order by lower(machine_name), machine_name`.pipe(
                Effect.flatMap(decodeMachineNames),
              );

        const byBatch = new Map<BatchId, RunCounts>();
        const machineNames = new Map<BatchId, Array<string>>();

        for (const { batch_id, status, count } of counts) {
          byBatch.set(batch_id, { ...(byBatch.get(batch_id) ?? noRuns), [status]: count });
        }

        for (const { batch_id, machine_name } of machines) {
          machineNames.set(batch_id, [...(machineNames.get(batch_id) ?? []), machine_name]);
        }

        return rows.map((row) => ({
          id: row.id,
          kind: row.kind,
          scope: row.scope_json,
          requestedBy: row.requested_by_json,
          ...(row.client_label !== null &&
            row.requested_by_json &&
            "userId" in row.requested_by_json &&
            row.requested_by_json.userId === reader.userId && { clientLabel: row.client_label }),
          requestedAt: row.requested_at,
          finishedAt: row.finished_at,
          counts: byBatch.get(row.id) ?? noRuns,
          machineNames: machineNames.get(row.id) ?? [],
        }));
      });

      const settleBatch = (runId: RunId) =>
        sql`update action_batches set finished_at = (
              select max(finished_at) from action_runs where batch_id = action_batches.id
            )
            where id = (select batch_id from action_runs where id = ${runId})
              and not exists (
                select 1 from action_runs
                where batch_id = action_batches.id and ${sql.in("status", activeStatuses)}
              )`;

      const matchingRun = ({ runId, machineId }: UnfinishedRun, statuses: ReadonlyArray<string>) =>
        sql.and([sql`id = ${runId}`, sql`machine_id = ${machineId}`, sql.in("status", statuses)]);

      return {
        createBatch: Effect.fn("ActivityStore.createBatch")(function* (batch) {
          const requestedAt = DateTime.formatIso(batch.requestedAt);
          const settled = batch.runs.every(({ outcome }) => outcome !== null);

          const created = yield* sql`insert into action_batches ${sql.insert({
            id: batch.id,
            kind: batch.kind,
            scope_json: encodeScope(batch.scope),
            requested_at: requestedAt,
            finished_at: settled ? requestedAt : null,
            client_label: batch.clientLabel ?? null,
            requested_by_json: batch.requestedBy === null ? null : encodeActor(batch.requestedBy),
          })} on conflict (id) do nothing returning id`;

          if (created.length === 0) {
            return false;
          }

          for (const runs of Arr.chunksOf(batch.runs, 1000)) {
            yield* sql`insert into action_runs ${sql.insert(
              Arr.map(runs, (run) => ({
                id: run.id,
                batch_id: batch.id,
                machine_id: run.machineId,
                machine_name: run.machineName,
                repository_key: run.repositoryKey,
                repository_name: run.repositoryName,
                path: run.path,
                request_json: encodeRequest(run.request),
                status: run.outcome?._tag ?? "Queued",
                outcome_json: run.outcome === null ? null : encodeOutcome(run.outcome),
                finished_at: run.outcome === null ? null : requestedAt,
              })),
            )}`;
          }

          return true;
        }, sql.withTransaction),
        markStarted: Effect.fn("ActivityStore.markStarted")(({ at, ...run }) =>
          sql`update action_runs set status = 'Running', started_at = ${DateTime.formatIso(at)}
              where ${matchingRun(run, activeStatuses)} returning id`.pipe(
            Effect.map((rows) => rows.length > 0),
          ),
        ),
        markProgress: Effect.fn("ActivityStore.markProgress")(({ line, ...run }) =>
          sql`update action_runs set progress = ${line} where ${matchingRun(run, activeStatuses)} returning id`.pipe(
            Effect.map((rows) => rows.length > 0),
          ),
        ),
        markFinished: Effect.fn("ActivityStore.markFinished")(function* ({
          outcome,
          output,
          at,
          ...run
        }) {
          const target = matchingRun(run, [...activeStatuses, "Interrupted"]);
          yield* sql`select id from action_batches
              where id = (select batch_id from action_runs where ${target}) for update`;

          const updated = yield* sql`update action_runs
                  set status = ${outcome._tag}, outcome_json = ${encodeOutcome(outcome)},
                      output_json = ${encodeOutput(output)}, progress = null,
                      finished_at = ${DateTime.formatIso(at)}
                  where ${target} returning id`;

          if (updated.length > 0) {
            if (outcome._tag === "Succeeded" && outcome.result._tag === "ArchiveDeleted") {
              yield* sql`delete from shared_archives where deletion_run_id = ${run.runId}`;
            }

            yield* settleBatch(run.runId);
          }

          return updated.length > 0;
        }, sql.withTransaction),
        unfinished: Effect.fn("ActivityStore.unfinished")((within) =>
          sql`select id, machine_id, request_json from action_runs where ${sql.and([
            sql.in("status", activeStatuses),
            ...(within._tag === "Machine" ? [sql`machine_id = ${within.machineId}`] : []),
            ...(within._tag === "Batch" ? [sql`batch_id = ${within.batchId}`] : []),
            ...(within._tag === "Run" ? [sql`id = ${within.runId}`] : []),
          ])}`.pipe(
            Effect.flatMap(decodeTargets),
            Effect.map((rows) =>
              rows.map(({ id, machine_id, request_json }) => ({
                runId: id,
                machineId: machine_id,
                request: request_json,
              })),
            ),
          ),
        ),
        activeBatches: Effect.fn("ActivityStore.activeBatches")((reader) =>
          sql`select * from ${batchesFor(reader)} as batch
              where finished_at is null order by requested_at`.pipe(
            Effect.flatMap(decodeBatches),
            Effect.flatMap((rows) => summarise(rows, reader)),
          ),
        ),
        activeRuns: Effect.fn("ActivityStore.activeRuns")((reader) =>
          sql`select ${runColumns} from action_runs
              where ${sql.in("status", activeStatuses)}
                and batch_id in (select id from ${batchesFor(reader)} as batch)
              order by sequence`.pipe(
            Effect.flatMap(decodeRuns),
            Effect.map((rows) => rows.map(toRun)),
          ),
        ),
        latestRuns: Effect.fn("ActivityStore.latestRuns")(function* (reader) {
          const since = DateTime.subtract(yield* DateTime.now, { days: latestRunDays });

          const rows = yield* sql`with finished as (
                select action_runs.*, case batch.kind
                  when 'Purge' then request_json::json -> 'target' ->> 'id'
                  when 'DeleteArchive' then request_json::json -> 'record' ->> 'id' end as item_id
                from action_runs join ${batchesFor(reader)} as batch on batch.id = batch_id
                where action_runs.finished_at >= ${DateTime.formatIso(since)}
                  and action_runs.status != 'MachineOffline'
              )
              select distinct on (machine_id, path, item_id) ${runColumns} from finished
              order by machine_id, path, item_id, finished_at desc, sequence desc`.pipe(
            Effect.flatMap(decodeRuns),
          );

          return rows.map(toRun);
        }),
        triedToPurge: Effect.fn("ActivityStore.triedToPurge")((ids, since) =>
          sql`with purges as materialized (
                select status, started_at, request_json::json -> 'target' ->> 'id' as id from action_runs
                where batch_id in (
                  select id from action_batches
                  where kind = 'Purge' and requested_at >= ${DateTime.formatIso(since)}
                )
              )
              select distinct id from purges
              where ${sql.in("id", ids)}
                and status not in ('Interrupted', 'MachineOffline') and (status <> 'Failed' or started_at is not null)`.pipe(
            Effect.flatMap(decodeTrashIds),
            Effect.map((rows) => new Set(rows.map(({ id }) => id))),
          ),
        ),
        activity: Effect.fn("ActivityStore.activity")(function* ({
          reader,
          filter,
          limit,
          before,
          skipBatches = 0,
          skipEvents = 0,
        }) {
          const { machineIds, repositoryKeys, outcomes, kinds, userIds } = filter;

          const anyOf = (column: string, values: ReadonlyArray<string>) =>
            values.length > 0 ? [sql.in(column, values)] : [];

          const upTo = (column: string) =>
            before === undefined ? [] : [sql`${sql(column)} <= ${DateTime.formatIso(before)}`];

          const matching = [
            ...anyOf("machine_id", machineIds),
            ...anyOf("repository_key", repositoryKeys),
            ...anyOf("status", outcomes),
          ];

          const batchMatching = [
            ...upTo("requested_at"),
            ...anyOf("requester", userIds),
            ...(matching.length === 0
              ? []
              : [
                  sql`exists (select 1 from action_runs where batch_id = batch.id and ${sql.and(matching)})`,
                ]),
          ];

          const visible =
            reader.role === "admin"
              ? []
              : [
                  sql`((owner is null and ${sql.in("event", eventsForEveryone)}) or owner = ${reader.userId})`,
                ];

          const eventMatching = [
            ...upTo("at"),
            ...visible,
            ...(machineIds.length === 0
              ? []
              : [
                  sql.or([
                    sql.in("machine_id", machineIds),
                    sql`(event = 'FileTransfer' and ${sql.or(machineIds.map((id) => sql`event_json::jsonb ->> 'destinationId' = ${id}`))})`,
                  ]),
                ]),
            ...anyOf("event", eventsOfKinds(kinds)),
            ...anyOf("actor", userIds),
          ];

          const batchRows =
            kinds.length === 0 || kinds.includes("Git")
              ? yield* sql`select * from ${batchesFor(reader)} as batch
                  where ${sql.and(batchMatching)}
                  order by requested_at desc, id desc limit ${limit + 1} offset ${skipBatches}`.pipe(
                  Effect.flatMap(decodeBatches),
                )
              : [];

          const eventRows =
            repositoryKeys.length === 0 &&
            outcomes.length === 0 &&
            (kinds.length === 0 || kinds.some((kind) => kind !== "Git"))
              ? yield* sql`select at, event_json, actor_json,
                    case when owner = ${reader.userId} then detail_json
                      when actor = ${reader.userId} and client_label is not null then json_build_object('viaClient', client_label)::text
                    end as detail_json
                  from hub_events
                  where ${sql.and(eventMatching)}
                  order by at desc, id desc limit ${limit + 1} offset ${skipEvents}`.pipe(
                  Effect.flatMap(decodeEvents),
                )
              : [];

          const batches = yield* summarise(batchRows, reader);

          const entries: Array<ActivityEntry> = [
            ...batches.map((batch) => ({ _tag: "Batch" as const, batch })),
            ...eventRows.map(({ at, event_json, actor_json, detail_json }) => ({
              _tag: "Event" as const,
              at,
              event: event_json,
              by: actor_json,
              detail: detail_json,
            })),
          ];

          const at = (entry: ActivityEntry) =>
            DateTime.toEpochMillis(entry._tag === "Batch" ? entry.batch.requestedAt : entry.at);

          entries.sort((left, right) => at(right) - at(left));

          return { entries: entries.slice(0, limit), hasMore: entries.length > limit };
        }),
        batch: Effect.fn("ActivityStore.batch")(function* (batchId, reader, includeOutput = true) {
          const rows =
            yield* sql`select * from ${batchesFor(reader)} as batch where id = ${batchId}`.pipe(
              Effect.flatMap(decodeBatches),
            );

          const [batch] = yield* summarise(rows, reader);

          if (batch === undefined) {
            return yield* new BatchNotFound({ batchId });
          }

          const output = includeOutput ? sql`output_json` : sql`'[]' as output_json`;

          const runs =
            yield* sql`select ${runColumns}, ${output} from action_runs where batch_id = ${batchId}
              order by lower(repository_name), lower(machine_name), path`.pipe(
              Effect.flatMap(decodeRunsWithOutput),
            );

          return {
            batch,
            runs: runs.map((row) => ({ run: toRun(row), output: row.output_json })),
          };
        }),
        prune: Effect.fn("ActivityStore.prune")(function* (cutoff) {
          const before = DateTime.formatIso(cutoff);

          yield* sql`delete from action_batches where requested_at < ${before}`;
          yield* sql`delete from hub_events where at < ${before}`;
        }, sql.withTransaction),
      };
    }),
  );
}
