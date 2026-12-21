import { Context, DateTime, Effect, Layer, Option, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { ReportedRoot } from "@fleetfrog/protocol/agent/rpcs";
import { MachineNotFound } from "@fleetfrog/protocol/dashboard/rpcs";
import {
  MachineId,
  MachineInfo,
  MachineKind,
  SystemUsage,
} from "@fleetfrog/protocol/domain/machine";
import { T3CodeStatus } from "@fleetfrog/protocol/domain/t3Code";
import { TrashedCheckout } from "@fleetfrog/protocol/domain/trash";

import { JsonColumn } from "../persistence/database.ts";

import type { SqlError } from "effect/sql";

const Timestamp = Schema.DateTimeUtcFromString;

const MachineRow = Schema.Struct({
  id: MachineId,
  info_json: JsonColumn(MachineInfo),
  custom_name: Schema.NullOr(Schema.String),
  custom_kind: Schema.NullOr(MachineKind),
  discovery_roots_json: JsonColumn(Schema.Array(Schema.String)),
  archive_folder: Schema.NullOr(Schema.String),
  root_statuses_json: JsonColumn(Schema.Array(ReportedRoot)),
  usage_json: Schema.NullOr(JsonColumn(SystemUsage)),
  trash_json: JsonColumn(Schema.Array(TrashedCheckout)),
  t3code_json: Schema.NullOr(Schema.String),
  paired_at: Timestamp,
  last_seen_at: Schema.NullOr(Timestamp),
  last_discovery_at: Schema.NullOr(Timestamp),
  last_status_at: Schema.NullOr(Timestamp),
});

export interface MachineRecord {
  readonly id: MachineId;
  readonly info: MachineInfo;
  readonly customName: string | null;
  readonly customKind: MachineKind | null;
  readonly discoveryRoots: ReadonlyArray<string>;
  readonly archiveFolder: string | null;
  readonly rootStatuses: ReadonlyArray<ReportedRoot>;
  readonly usage: SystemUsage | null;
  readonly trash: ReadonlyArray<TrashedCheckout>;
  readonly t3Code: T3CodeStatus | null;
  readonly pairedAt: DateTime.Utc;
  readonly lastSeenAt: DateTime.Utc | null;
  readonly lastDiscoveryAt: DateTime.Utc | null;
  readonly lastStatusAt: DateTime.Utc | null;
}

const decodeRows = Schema.decodeUnknownEffect(Schema.Array(MachineRow));
const encodeInfo = Schema.encodeSync(JsonColumn(MachineInfo));
const encodeRoots = Schema.encodeSync(JsonColumn(Schema.Array(Schema.String)));
const encodeRootStatuses = Schema.encodeSync(JsonColumn(Schema.Array(ReportedRoot)));
const encodeUsage = Schema.encodeSync(JsonColumn(SystemUsage));
const encodeTrash = Schema.encodeSync(JsonColumn(Schema.Array(TrashedCheckout)));
const encodeT3Code = Schema.encodeSync(JsonColumn(T3CodeStatus));
const decodeT3Code = Schema.decodeUnknownOption(JsonColumn(T3CodeStatus));

export class MachineStore extends Context.Service<
  MachineStore,
  {
    readonly all: Effect.Effect<ReadonlyArray<MachineRecord>>;
    readonly find: (id: MachineId) => Effect.Effect<MachineRecord, MachineNotFound>;
    readonly findIdByTokenHash: (tokenHash: string) => Effect.Effect<Option.Option<MachineId>>;
    readonly create: (machine: {
      readonly id: MachineId;
      readonly tokenHash: string;
      readonly info: MachineInfo;
      readonly discoveryRoots: ReadonlyArray<string>;
      readonly pairedAt: DateTime.Utc;
    }) => Effect.Effect<void>;
    readonly recordConnection: (connection: {
      readonly machineId: MachineId;
      readonly info: MachineInfo;
    }) => Effect.Effect<void>;
    readonly recordSeen: (id: MachineId) => Effect.Effect<void>;
    readonly recordScan: (scan: {
      readonly machineId: MachineId;
      readonly kind: "discovery" | "status";
      readonly completedAt: DateTime.Utc;
    }) => Effect.Effect<void>;
    readonly recordUsage: (report: {
      readonly machineId: MachineId;
      readonly usage: SystemUsage;
    }) => Effect.Effect<void>;
    readonly recordRootStatuses: (report: {
      readonly machineId: MachineId;
      readonly roots: ReadonlyArray<ReportedRoot>;
    }) => Effect.Effect<void>;
    readonly rename: (rename: {
      readonly machineId: MachineId;
      readonly customName: string | null;
    }) => Effect.Effect<void, MachineNotFound>;
    readonly setKind: (update: {
      readonly machineId: MachineId;
      readonly kind: MachineKind | null;
    }) => Effect.Effect<void, MachineNotFound>;
    readonly setDiscoveryRoots: (update: {
      readonly machineId: MachineId;
      readonly roots: ReadonlyArray<string>;
    }) => Effect.Effect<void, MachineNotFound>;
    readonly recordTrash: (report: {
      readonly machineId: MachineId;
      readonly items: ReadonlyArray<TrashedCheckout>;
    }) => Effect.Effect<void>;
    readonly recordT3Code: (report: {
      readonly machineId: MachineId;
      readonly status: T3CodeStatus;
    }) => Effect.Effect<void>;
    readonly setArchiveFolder: (update: {
      readonly machineId: MachineId;
      readonly folder: string | null;
    }) => Effect.Effect<void, MachineNotFound>;
    readonly remove: (id: MachineId) => Effect.Effect<void, MachineNotFound>;
  }
>()("fleetfrog/MachineStore") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const now = DateTime.now.pipe(Effect.map(DateTime.formatIso));

      const toRecords = (rows: ReadonlyArray<unknown>) =>
        decodeRows(rows).pipe(
          Effect.map((decoded) =>
            decoded.map((row) => ({
              id: row.id,
              info: row.info_json,
              customName: row.custom_name,
              customKind: row.custom_kind,
              discoveryRoots: row.discovery_roots_json,
              archiveFolder: row.archive_folder,
              rootStatuses: row.root_statuses_json,
              usage: row.usage_json,
              trash: row.trash_json,
              t3Code:
                row.t3code_json === null ? null : Option.getOrNull(decodeT3Code(row.t3code_json)),
              pairedAt: row.paired_at,
              lastSeenAt: row.last_seen_at,
              lastDiscoveryAt: row.last_discovery_at,
              lastStatusAt: row.last_status_at,
            })),
          ),
        );

      const updateOne = (
        machineId: MachineId,
        statement: Effect.Effect<ReadonlyArray<unknown>, SqlError.SqlError>,
      ) =>
        statement.pipe(
          Effect.orDie,
          Effect.flatMap((rows) =>
            rows.length === 0 ? Effect.fail(new MachineNotFound({ machineId })) : Effect.void,
          ),
        );

      return {
        all: sql`select * from machines order by paired_at`.pipe(
          Effect.flatMap(toRecords),
          Effect.orDie,
        ),
        find: Effect.fn("MachineStore.find")((machineId) =>
          sql`select * from machines where id = ${machineId}`.pipe(
            Effect.flatMap(toRecords),
            Effect.orDie,
            Effect.flatMap(([record]) =>
              record === undefined
                ? Effect.fail(new MachineNotFound({ machineId }))
                : Effect.succeed(record),
            ),
          ),
        ),
        findIdByTokenHash: Effect.fn("MachineStore.findIdByTokenHash")(
          (tokenHash) =>
            sql<{
              id: string;
            }>`select id from machines where token_hash = ${tokenHash}`.pipe(
              Effect.flatMap(
                Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ id: MachineId }))),
              ),
              Effect.map((rows) => Option.fromNullishOr(rows[0]?.id)),
            ),
          Effect.orDie,
        ),
        create: Effect.fn("MachineStore.create")(function* (machine) {
          yield* sql`insert into machines ${sql.insert({
            id: machine.id,
            token_hash: machine.tokenHash,
            info_json: encodeInfo(machine.info),
            discovery_roots_json: encodeRoots(machine.discoveryRoots),
            paired_at: DateTime.formatIso(machine.pairedAt),
          })}`;
        }, Effect.orDie),
        recordConnection: Effect.fn("MachineStore.recordConnection")(function* ({
          machineId,
          info,
        }) {
          yield* sql`update machines set info_json = ${encodeInfo(info)}, last_seen_at = ${yield* now} where id = ${machineId}`;
        }, Effect.orDie),
        recordSeen: Effect.fn("MachineStore.recordSeen")(
          function* (id) {
            yield* sql`update machines set last_seen_at = ${yield* now} where id = ${id}`;
          },
          Effect.catch(() =>
            Effect.logWarning("Could not save the machine's last connection time."),
          ),
        ),
        recordScan: Effect.fn("MachineStore.recordScan")(
          ({ machineId, kind, completedAt }) => {
            const at = DateTime.formatIso(completedAt);

            return kind === "discovery"
              ? sql`update machines set last_discovery_at = ${at}, last_status_at = ${at} where id = ${machineId}`
              : sql`update machines set last_status_at = ${at} where id = ${machineId}`;
          },
          Effect.asVoid,
          Effect.orDie,
        ),
        recordUsage: Effect.fn("MachineStore.recordUsage")(
          ({ machineId, usage }) =>
            sql`update machines set usage_json = ${encodeUsage(usage)} where id = ${machineId}`,
          Effect.asVoid,
          Effect.orDie,
        ),
        recordRootStatuses: Effect.fn("MachineStore.recordRootStatuses")(
          ({ machineId, roots }) =>
            sql`update machines set root_statuses_json = ${encodeRootStatuses(roots)} where id = ${machineId}`,
          Effect.asVoid,
          Effect.orDie,
        ),
        rename: Effect.fn("MachineStore.rename")(({ machineId, customName }) =>
          updateOne(
            machineId,
            sql`update machines set custom_name = ${customName} where id = ${machineId} returning id`,
          ),
        ),
        setKind: Effect.fn("MachineStore.setKind")(({ machineId, kind }) =>
          updateOne(
            machineId,
            sql`update machines set custom_kind = ${kind} where id = ${machineId} returning id`,
          ),
        ),
        setDiscoveryRoots: Effect.fn("MachineStore.setDiscoveryRoots")(({ machineId, roots }) =>
          updateOne(
            machineId,
            sql`update machines set discovery_roots_json = ${encodeRoots(roots)} where id = ${machineId} returning id`,
          ),
        ),
        recordTrash: Effect.fn("MachineStore.recordTrash")(
          ({ machineId, items }) =>
            sql`update machines set trash_json = ${encodeTrash(items)} where id = ${machineId}`,
          Effect.orDie,
          Effect.asVoid,
        ),
        recordT3Code: Effect.fn("MachineStore.recordT3Code")(
          ({ machineId, status }) => {
            const { reading } = status;

            const stored =
              reading._tag === "Read"
                ? {
                    ...reading,
                    projects: reading.projects.map((project) => ({ ...project, icon: null })),
                  }
                : reading;

            return sql`update machines set t3code_json = ${encodeT3Code({ ...status, reading: stored })} where id = ${machineId}`;
          },
          Effect.orDie,
          Effect.asVoid,
        ),
        setArchiveFolder: Effect.fn("MachineStore.setArchiveFolder")(({ machineId, folder }) =>
          updateOne(
            machineId,
            sql`update machines set archive_folder = ${folder} where id = ${machineId} returning id`,
          ),
        ),
        remove: Effect.fn("MachineStore.remove")((machineId) =>
          updateOne(machineId, sql`delete from machines where id = ${machineId} returning id`),
        ),
      };
    }),
  );
}
