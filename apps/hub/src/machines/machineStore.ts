import { createHash } from "node:crypto";

import { Context, DateTime, Duration, Effect, Layer, Option, Schema, Struct } from "effect";
import { SqlClient } from "effect/sql";

import { ReportedRoot } from "@fleetfrog/protocol/agent/rpcs";
import { MachineNotFound } from "@fleetfrog/protocol/dashboard/rpcs";
import { Tier } from "@fleetfrog/protocol/domain/action";
import { supports } from "@fleetfrog/protocol/domain/agentFeature";
import { AgentUpdate } from "@fleetfrog/protocol/domain/agentUpdate";
import { CodingAgentProgram } from "@fleetfrog/protocol/domain/codingAgent";
import { Amount } from "@fleetfrog/protocol/domain/count";
import { DiskFigure } from "@fleetfrog/protocol/domain/disk";
import { HistoryTool, CollectionCounts } from "@fleetfrog/protocol/domain/history";
import { MachineId, MachineInfo, SystemUsage } from "@fleetfrog/protocol/domain/machine";
import { MachinePurpose } from "@fleetfrog/protocol/domain/machineFeature";
import { MachineGroupId } from "@fleetfrog/protocol/domain/machineGroup";
import { MachineIcon } from "@fleetfrog/protocol/domain/machineIcon";
import { MachineLinks } from "@fleetfrog/protocol/domain/machineLink";
import { MachineReading, readingRanges } from "@fleetfrog/protocol/domain/machineReading";
import { SshName } from "@fleetfrog/protocol/domain/sshName";
import { TailscaleNodeId } from "@fleetfrog/protocol/domain/tailscale";
import { RecordedTrashedCheckout, type TrashedCheckout } from "@fleetfrog/protocol/domain/trash";
import { UploadedImage } from "@fleetfrog/protocol/domain/uploadedImage";
import { UserId } from "@fleetfrog/protocol/domain/user";

import { diagnostic } from "../hubTracing.ts";
import { knownIcon } from "../icons/iconPictures.ts";
import { JsonColumn } from "../persistence/database.ts";
import { chosenAndSupported } from "./machineFeatures.ts";
import { readingRow } from "./readingRow.ts";

import type { SqlError } from "effect/sql";

import type { AgentCapabilities } from "@fleetfrog/protocol/domain/action";
import type { SessionCollection } from "@fleetfrog/protocol/domain/fleet";
import type { MachineFeature, MachineFeatures } from "@fleetfrog/protocol/domain/machineFeature";
import type { MachineIconChoice } from "@fleetfrog/protocol/domain/machineIcon";
import type {
  DiskReadings,
  MachineReadings,
  ReadingRange,
} from "@fleetfrog/protocol/domain/machineReading";

import type { StorageError } from "../persistence/storageFailure.ts";

const Timestamp = Schema.DateTimeUtcFromString;
const readingsKept = { days: 7 };

const CodingAgentsColumn = JsonColumn(Schema.Array(CodingAgentProgram));

export const MachineRow = Schema.Struct({
  id: MachineId,
  info_json: JsonColumn(MachineInfo),
  allowed_tiers_json: Schema.NullOr(JsonColumn(Schema.Array(Tier))),
  custom_name: Schema.NullOr(Schema.String),
  ssh_name: Schema.NullOr(SshName),
  include_in_fleet_stats: Schema.Boolean,
  custom_icon_json: Schema.NullOr(JsonColumn(MachineIcon)),
  group_id: Schema.NullOr(MachineGroupId),
  discovery_roots_json: JsonColumn(Schema.Array(Schema.String)),
  archive_folder: Schema.NullOr(Schema.String),
  root_statuses_json: JsonColumn(Schema.Array(ReportedRoot)),
  usage_json: Schema.NullOr(JsonColumn(SystemUsage)),
  disk_figure_json: JsonColumn(DiskFigure),
  trash_json: JsonColumn(Schema.Array(RecordedTrashedCheckout)),
  paired_at: Timestamp,
  last_seen_at: Schema.NullOr(Timestamp),
  last_discovery_at: Schema.NullOr(Timestamp),
  last_status_at: Schema.NullOr(Timestamp),
  uncollected_tools: Schema.Array(HistoryTool),
  purpose: Schema.NullOr(MachinePurpose),
  links_json: JsonColumn(MachineLinks),
  has_repositories: Schema.Boolean,
  allows_repositories: Schema.Boolean,
  allows_t3_projects: Schema.NullOr(Schema.Boolean),
  allows_skills: Schema.NullOr(Schema.Boolean),
  library_folders: Schema.NullOr(Schema.Array(Schema.String)),
  has_sessions: Schema.Boolean,
  t3_code_version: Schema.NullOr(Schema.String),
  coding_agents_json: Schema.NullOr(CodingAgentsColumn),
  agent_update_json: Schema.NullOr(JsonColumn(AgentUpdate)),
  tailscale_node_id: Schema.NullOr(TailscaleNodeId),
});

export interface MachineRecord {
  readonly id: MachineId;
  readonly info: MachineInfo;
  readonly customName: string | null;
  readonly sshName: string | null;
  readonly includeInFleetStats: boolean;
  readonly customIcon: MachineIcon | null;
  readonly groupId: MachineGroupId | null;
  readonly purpose: MachinePurpose | null;
  readonly links: MachineLinks;
  readonly features: MachineFeatures;
  readonly chosenFeatures: MachineFeatures;
  readonly allowsRepositories: boolean;
  readonly allowsT3Projects: boolean | null;
  readonly allowsSkills: boolean | null;
  readonly libraryFolders: ReadonlyArray<string> | null;
  readonly discoveryRoots: ReadonlyArray<string>;
  readonly archiveFolder: string | null;
  readonly rootStatuses: ReadonlyArray<ReportedRoot>;
  readonly usage: SystemUsage | null;
  readonly diskFigure: DiskFigure;
  readonly trash: ReadonlyArray<RecordedTrashedCheckout>;
  readonly pairedAt: DateTime.Utc;
  readonly lastPermissions?: readonly Tier[] | null;
  readonly lastSeenAt: DateTime.Utc | null;
  readonly lastDiscoveryAt: DateTime.Utc | null;
  readonly lastStatusAt: DateTime.Utc | null;
  readonly sessionCollection: ReadonlyArray<SessionCollection>;
  readonly t3CodeVersion: string | null;
  readonly codingAgents: ReadonlyArray<CodingAgentProgram> | null;
  readonly update: AgentUpdate | null;
  readonly tailscaleNode: TailscaleNodeId | null;
}

const decodeRows = Schema.decodeUnknownEffect(Schema.Array(MachineRow));

const decodeOwners = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ owner: Schema.NullOr(UserId) })),
);

const decodeNodes = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ node: TailscaleNodeId })),
);

const decodeImages = Schema.decodeUnknownEffect(Schema.Array(UploadedImage));

const decodeReadings = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      ...Struct.omit(MachineReading.fields, ["network"]),
      at: Schema.DateTimeUtcFromDate,
      networkReceived: Schema.NullOr(Amount),
      networkSent: Schema.NullOr(Amount),
    }),
  ),
);

const decodeDiskReadings = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({ name: Schema.String, at: Schema.DateTimeUtcFromDate, usedBytes: Amount }),
  ),
);

const featureColumns = {
  repositories: "has_repositories",
  sessions: "has_sessions",
} as const satisfies Record<MachineFeature, keyof typeof MachineRow.fields>;

const encodeIcon = Schema.encodeSync(JsonColumn(MachineIcon));

const decodeReadingContext = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct(Struct.pick(MachineRow.fields, ["info_json"]))),
);

const quietScanGap = Duration.seconds(30);

const encodeInfo = Schema.encodeSync(JsonColumn(MachineInfo));
const encodeRoots = Schema.encodeSync(JsonColumn(Schema.Array(Schema.String)));
const encodeRootStatuses = Schema.encodeSync(JsonColumn(Schema.Array(ReportedRoot)));
const encodeDiskFigure = Schema.encodeSync(JsonColumn(DiskFigure));
const encodeLinks = Schema.encodeSync(JsonColumn(MachineLinks));
const encodeUsage = Schema.encodeSync(JsonColumn(SystemUsage));
const encodeCodingAgents = Schema.encodeSync(CodingAgentsColumn);
const encodeCollectionCounts = Schema.encodeSync(JsonColumn(Schema.Array(CollectionCounts)));
const encodeAgentUpdate = Schema.encodeSync(JsonColumn(AgentUpdate));

const decodeTrash = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct(Struct.pick(MachineRow.fields, ["trash_json"]))),
);

const encodeTrash = Schema.encodeSync(JsonColumn(Schema.Array(RecordedTrashedCheckout)));

function toSaved(choice: MachineIconChoice) {
  if (choice._tag !== "Upload") {
    return { icon: choice, image: null };
  }

  const { image } = choice;
  const id = createHash("sha256").update(image.data).digest("hex");

  return { icon: MachineIcon.cases.Image.make({ id }), image };
}

export class MachineStore extends Context.Service<
  MachineStore,
  {
    readonly all: Effect.Effect<ReadonlyArray<MachineRecord>, StorageError>;
    readonly find: (id: MachineId) => Effect.Effect<MachineRecord, StorageError | MachineNotFound>;
    readonly findForChange: (
      id: MachineId,
    ) => Effect.Effect<MachineRecord, StorageError | MachineNotFound>;
    readonly findIdByTokenHash: (
      tokenHash: string,
    ) => Effect.Effect<Option.Option<MachineId>, StorageError>;
    readonly create: (machine: {
      readonly id: MachineId;
      readonly tokenHash: string;
      readonly info: MachineInfo;
      readonly discoveryRoots: ReadonlyArray<string>;
      readonly pairedAt: DateTime.Utc;
      readonly owner: UserId | null;
      readonly purpose: MachinePurpose | null;
      readonly features: MachineFeatures;
    }) => Effect.Effect<void, StorageError>;
    readonly pairAgain: (pairing: {
      readonly machineId: MachineId;
      readonly tokenHash: string;
      readonly info: MachineInfo;
      readonly pairedAt: DateTime.Utc;
    }) => Effect.Effect<void, StorageError | MachineNotFound>;
    readonly recordConnection: (connection: {
      readonly machineId: MachineId;
      readonly info: MachineInfo;
    }) => Effect.Effect<void, StorageError>;
    readonly recordPermissions: (
      id: MachineId,
      reported: Pick<
        AgentCapabilities,
        "allowedTiers" | "libraryFolders" | "linkGroup" | "permissions" | "policyReadable"
      >,
    ) => Effect.Effect<{ readonly repositoriesChanged: boolean }, StorageError>;
    readonly linkedTo: (id: MachineId) => Effect.Effect<readonly MachineRecord[], StorageError>;
    readonly recordSeen: (id: MachineId) => Effect.Effect<void, StorageError>;
    readonly recordScan: (scan: {
      readonly machineId: MachineId;
      readonly kind: "discovery" | "status";
      readonly completedAt: DateTime.Utc;
    }) => Effect.Effect<void, StorageError>;
    readonly recordQuietScan: (scan: {
      readonly machineId: MachineId;
      readonly completedAt: DateTime.Utc;
    }) => Effect.Effect<boolean, StorageError>;
    readonly recordUsage: (report: {
      readonly machineId: MachineId;
      readonly usage: SystemUsage;
      readonly tailscaleNode?: string | undefined;
    }) => Effect.Effect<void, StorageError>;
    readonly tailscaleNodes: Effect.Effect<ReadonlySet<TailscaleNodeId>, StorageError>;
    readonly readings: (query: {
      readonly machineId: MachineId;
      readonly range: ReadingRange;
    }) => Effect.Effect<MachineReadings, StorageError>;
    readonly diskReadings: (
      machineId: MachineId,
    ) => Effect.Effect<ReadonlyArray<DiskReadings>, StorageError>;
    readonly recordRootStatuses: (report: {
      readonly machineId: MachineId;
      readonly roots: ReadonlyArray<ReportedRoot>;
    }) => Effect.Effect<void, StorageError>;
    readonly rename: (rename: {
      readonly machineId: MachineId;
      readonly customName: string | null;
    }) => Effect.Effect<void, StorageError | MachineNotFound>;
    readonly setIcon: (update: {
      readonly machineId: MachineId;
      readonly icon: MachineIconChoice | null;
    }) => Effect.Effect<void, StorageError | MachineNotFound>;
    readonly setGroup: (update: {
      readonly machineId: MachineId;
      readonly groupId: MachineGroupId | null;
    }) => Effect.Effect<void, StorageError | MachineNotFound>;
    readonly setPurpose: (update: {
      readonly machineId: MachineId;
      readonly purpose: MachinePurpose | null;
    }) => Effect.Effect<void, StorageError | MachineNotFound>;
    readonly setSshName: (update: {
      readonly machineId: MachineId;
      readonly sshName: string | null;
    }) => Effect.Effect<void, StorageError | MachineNotFound>;
    readonly setFleetStats: (update: {
      readonly machineId: MachineId;
      readonly includeInFleetStats: boolean;
    }) => Effect.Effect<void, StorageError | MachineNotFound>;
    readonly setLinks: (update: {
      readonly machineId: MachineId;
      readonly links: MachineLinks;
    }) => Effect.Effect<void, StorageError | MachineNotFound>;
    readonly setFeature: (update: {
      readonly machineId: MachineId;
      readonly feature: MachineFeature;
      readonly enabled: boolean;
    }) => Effect.Effect<void, StorageError | MachineNotFound>;
    readonly setDiskFigure: (update: {
      readonly machineId: MachineId;
      readonly figure: DiskFigure;
    }) => Effect.Effect<void, StorageError | MachineNotFound>;
    readonly findImage: (id: string) => Effect.Effect<Option.Option<UploadedImage>, StorageError>;
    readonly setDiscoveryRoots: (update: {
      readonly machineId: MachineId;
      readonly roots: ReadonlyArray<string>;
    }) => Effect.Effect<void, StorageError | MachineNotFound>;
    readonly recordTrash: (report: {
      readonly machineId: MachineId;
      readonly items: ReadonlyArray<TrashedCheckout>;
    }) => Effect.Effect<void, StorageError>;
    readonly setArchiveFolder: (update: {
      readonly machineId: MachineId;
      readonly folder: string | null;
    }) => Effect.Effect<void, StorageError | MachineNotFound>;
    readonly recordCodingAgents: (report: {
      readonly machineId: MachineId;
      readonly programs: ReadonlyArray<CodingAgentProgram>;
    }) => Effect.Effect<boolean, StorageError>;
    readonly recordT3CodeVersion: (report: {
      readonly machineId: MachineId;
      readonly version: string | null;
    }) => Effect.Effect<boolean, StorageError>;
    readonly changeAgentUpdate: (
      machineId: MachineId,
      change: (machine: MachineRecord) => AgentUpdate | null,
    ) => Effect.Effect<boolean, StorageError>;
    readonly recordCollectionCounts: (report: {
      readonly machineId: MachineId;
      readonly counts: ReadonlyArray<CollectionCounts>;
    }) => Effect.Effect<{ readonly changedFor: UserId | null }, StorageError>;
    readonly setSessionCollection: (update: {
      readonly machineId: MachineId;
      readonly tool: HistoryTool;
      readonly enabled: boolean;
    }) => Effect.Effect<void, StorageError | MachineNotFound>;
    readonly remove: (id: MachineId) => Effect.Effect<void, StorageError | MachineNotFound>;
  }
>()("fleetfrog/MachineStore") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const now = DateTime.now.pipe(Effect.map(DateTime.formatIso));

      const toRecords = (rows: ReadonlyArray<unknown>) =>
        decodeRows(rows).pipe(
          Effect.map((decoded) =>
            decoded.map((row) => {
              const icon = row.custom_icon_json;

              const unknown =
                (icon?._tag === "Logo" || icon?._tag === "Device") &&
                !knownIcon(icon._tag.toLowerCase() + ":" + icon.name);

              const chosenFeatures = {
                repositories: row.has_repositories,
                sessions: row.has_sessions,
              };

              return {
                id: row.id,
                info: row.info_json,
                lastPermissions: row.allowed_tiers_json,
                customName: row.custom_name,
                sshName: row.ssh_name,
                includeInFleetStats: row.include_in_fleet_stats,
                customIcon: unknown ? null : icon,
                groupId: row.group_id,
                purpose: row.purpose,
                links: row.links_json,
                features: chosenAndSupported(
                  {
                    ...chosenFeatures,
                    repositories: chosenFeatures.repositories && row.allows_repositories,
                  },
                  row.info_json,
                ),
                chosenFeatures,
                allowsRepositories: row.allows_repositories,
                allowsT3Projects: row.allows_t3_projects,
                allowsSkills: row.allows_skills,
                libraryFolders: row.library_folders,
                discoveryRoots: row.discovery_roots_json,
                archiveFolder: row.archive_folder,
                rootStatuses: row.root_statuses_json,
                usage: row.usage_json,
                diskFigure: row.disk_figure_json,
                trash: row.trash_json,
                pairedAt: row.paired_at,
                lastSeenAt: row.last_seen_at,
                lastDiscoveryAt: row.last_discovery_at,
                lastStatusAt: row.last_status_at,
                sessionCollection: HistoryTool.literals.map((tool) => ({
                  tool,
                  enabled: !row.uncollected_tools.includes(tool),
                })),
                t3CodeVersion: row.t3_code_version,
                codingAgents: row.coding_agents_json,
                update: row.agent_update_json,
                tailscaleNode: row.tailscale_node_id,
              };
            }),
          ),
        );

      const findOne = (
        machineId: MachineId,
        statement: Effect.Effect<ReadonlyArray<unknown>, SqlError.SqlError>,
      ) =>
        statement.pipe(
          Effect.flatMap(toRecords),
          Effect.flatMap(([record]) =>
            record === undefined
              ? Effect.fail(new MachineNotFound({ machineId }))
              : Effect.succeed(record),
          ),
        );

      const updateOne = (
        machineId: MachineId,
        statement: Effect.Effect<ReadonlyArray<unknown>, SqlError.SqlError>,
      ) =>
        statement.pipe(
          Effect.flatMap((rows) =>
            rows.length === 0 ? Effect.fail(new MachineNotFound({ machineId })) : Effect.void,
          ),
        );

      return {
        all: sql`select * from machines order by paired_at`.pipe(Effect.flatMap(toRecords)),
        find: Effect.fn("MachineStore.find")((machineId) =>
          findOne(machineId, sql`select * from machines where id = ${machineId}`),
        ),
        findForChange: Effect.fn(
          "MachineStore.findForChange",
          diagnostic("renameStep"),
        )((machineId) =>
          findOne(machineId, sql`select * from machines where id = ${machineId} for no key update`),
        ),
        findIdByTokenHash: Effect.fn("MachineStore.findIdByTokenHash")((tokenHash) =>
          sql`select id from machines where token_hash = ${tokenHash}`.pipe(
            Effect.flatMap(
              Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ id: MachineId }))),
            ),
            Effect.map((rows) => Option.fromNullishOr(rows[0]?.id)),
          ),
        ),
        create: Effect.fn("MachineStore.create")(function* (machine) {
          const features = chosenAndSupported(machine.features, machine.info);

          yield* sql`insert into machines ${sql.insert({
            id: machine.id,
            token_hash: machine.tokenHash,
            info_json: encodeInfo(machine.info),
            discovery_roots_json: encodeRoots(machine.discoveryRoots),
            paired_at: DateTime.formatIso(machine.pairedAt),
            purpose: machine.purpose,
            has_repositories: features.repositories,
            has_sessions: features.sessions,
          })}`;
          yield* sql`update machines set owner = (${
            machine.owner === null
              ? sql`select id from users where role = 'admin' order by created_at, id limit 1`
              : sql`select id from users where id = ${machine.owner}`
          }) where id = ${machine.id}`;
        }, sql.withTransaction),
        pairAgain: Effect.fn("MachineStore.pairAgain")(({ machineId, tokenHash, info, pairedAt }) =>
          updateOne(
            machineId,
            sql`update machines set token_hash = ${tokenHash}, paired_at = ${DateTime.formatIso(pairedAt)},
                tailscale_node_id = null,
                has_repositories = has_repositories and ${supports({ info }, "repositories")},
                has_sessions = has_sessions and ${supports({ info }, "sessions")}
              where id = ${machineId} returning id`,
          ),
        ),
        recordConnection: Effect.fn("MachineStore.recordConnection")(function* ({
          machineId,
          info,
        }) {
          yield* sql`update machines set info_json = ${encodeInfo(info)}, last_seen_at = ${yield* now}
            where id = ${machineId}`;
        }),
        recordPermissions: Effect.fn("MachineStore.recordPermissions")(function* (
          id,
          { allowedTiers, libraryFolders = [], linkGroup = null, permissions, policyReadable },
        ) {
          yield* sql`update machines set link_group=${linkGroup}
            where id=${id} and link_group is distinct from ${linkGroup}`;

          if (!policyReadable) {
            yield* sql`update machines set allowed_tiers_json=null where id=${id}`;

            return { repositoriesChanged: false };
          }

          const hidesPrograms =
            permissions?.repositories !== undefined && !allowedTiers.includes("sessions");

          yield* sql`update machines set allowed_tiers_json=${JSON.stringify(allowedTiers)},
              allows_t3_projects=${permissions?.["t3-projects"] ?? null},
              allows_skills=${permissions?.skills ?? null},
              library_folders=${permissions?.["library-folders"] ? [...libraryFolders] : null},
              coding_agents_json=case when ${hidesPrograms} then '[]' else coding_agents_json end,
              t3_code_version=case when ${hidesPrograms} then null else t3_code_version end
            where id=${id}`;

          const allows = permissions?.repositories ?? true;

          const changed = yield* sql`update machines set allows_repositories=${allows}
            where id=${id} and allows_repositories <> ${allows} returning id`;

          return { repositoriesChanged: changed.length > 0 };
        }),
        linkedTo: Effect.fn("MachineStore.linkedTo")((id) =>
          sql`select other.* from machines other join machines this using (link_group)
            where this.id = ${id} and other.id <> this.id`.pipe(Effect.flatMap(toRecords)),
        ),
        recordSeen: Effect.fn("MachineStore.recordSeen")(function* (id) {
          yield* sql`update machines set last_seen_at = ${yield* now} where id = ${id}`;
        }),
        recordScan: Effect.fn("MachineStore.recordScan")(({ machineId, kind, completedAt }) => {
          const at = DateTime.formatIso(completedAt);

          return kind === "discovery"
            ? sql`update machines set last_discovery_at = ${at}, last_status_at = ${at} where id = ${machineId}`
            : sql`update machines set last_status_at = ${at} where id = ${machineId}`;
        }, Effect.asVoid),
        recordQuietScan: Effect.fn("MachineStore.recordQuietScan")(
          ({ machineId, completedAt }) => {
            const at = DateTime.formatIso(completedAt);
            const recent = DateTime.formatIso(DateTime.subtractDuration(completedAt, quietScanGap));

            return sql`update machines set last_status_at = ${at}
              where id = ${machineId}
                and (last_status_at is null or last_status_at not between ${recent} and ${at})
              returning id`;
          },
          Effect.map((recorded) => recorded.length > 0),
        ),
        recordUsage: Effect.fn("MachineStore.recordUsage")(function* ({
          machineId,
          usage,
          tailscaleNode = null,
        }) {
          const [machine] = yield* sql`update machines set usage_json = ${encodeUsage(usage)},
                tailscale_node_id = coalesce(${tailscaleNode}, tailscale_node_id)
              where id = ${machineId} returning info_json`.pipe(
            Effect.flatMap(decodeReadingContext),
          );

          if (machine === undefined) {
            return;
          }

          const at = yield* DateTime.now;

          yield* sql`insert into machine_readings ${sql.insert(
            readingRow({ machineId, at, usage, system: machine.info_json.system }),
          )} on conflict (machine_id, at) do nothing`;
          yield* sql`delete from machine_readings where machine_id = ${machineId} and at < ${DateTime.formatIso(DateTime.subtract(at, readingsKept))}`;
        }, sql.withTransaction),
        tailscaleNodes:
          sql`select tailscale_node_id as node from machines where tailscale_node_id is not null`.pipe(
            Effect.flatMap(decodeNodes),
            Effect.map((rows) => new Set(rows.map(({ node }) => node))),
          ),
        readings: Effect.fn("MachineStore.readings")(function* ({ machineId, range }) {
          const { length, step } = readingRanges[range];
          const until = yield* DateTime.now;
          const since = DateTime.subtractDuration(until, length);

          const readings =
            yield* sql`select date_bin(make_interval(secs => ${Duration.toSeconds(step)}), at, 'epoch') as at,
              avg(cpu) as cpu, avg(memory) as memory, avg(gpu) as gpu,
              avg(network_received) as "networkReceived", avg(network_sent) as "networkSent",
              avg(cpu_celsius) as "cpuCelsius"
            from machine_readings
            where machine_id = ${machineId} and at > ${DateTime.formatIso(since)}
            group by 1 order by 1`.pipe(Effect.flatMap(decodeReadings));

          return {
            until,
            readings: readings.map(({ networkReceived, networkSent, ...reading }) => ({
              ...reading,
              network:
                networkReceived === null || networkSent === null
                  ? null
                  : { receivedBytesPerSecond: networkReceived, sentBytesPerSecond: networkSent },
            })),
          };
        }),
        diskReadings: Effect.fn("MachineStore.diskReadings")(function* (machineId) {
          const { length, step } = readingRanges.week;
          const since = DateTime.subtractDuration(yield* DateTime.now, length);

          const rows =
            yield* sql`select disk.name, date_bin(make_interval(secs => ${Duration.toSeconds(step)}), at, 'epoch') as at,
              avg(disk.used::double precision) as "usedBytes"
            from machine_readings, jsonb_each_text(disks_json::jsonb) as disk(name, used)
            where machine_id = ${machineId} and at > ${DateTime.formatIso(since)}
            group by 1, 2 order by 1, 2`.pipe(Effect.flatMap(decodeDiskReadings));

          return [...Map.groupBy(rows, ({ name }) => name)].map(([name, readings]) => ({
            name,
            readings: readings.map(({ at, usedBytes }) => ({ at, usedBytes })),
          }));
        }),
        recordRootStatuses: Effect.fn("MachineStore.recordRootStatuses")(
          ({ machineId, roots }) =>
            sql`update machines set root_statuses_json = ${encodeRootStatuses(roots)} where id = ${machineId}`,
          Effect.asVoid,
        ),
        rename: Effect.fn(
          "MachineStore.rename",
          diagnostic("renameStep"),
        )(({ machineId, customName }) =>
          updateOne(
            machineId,
            sql`update machines set custom_name = ${customName} where id = ${machineId} returning id`,
          ),
        ),
        setIcon: Effect.fn("MachineStore.setIcon")(function* ({ machineId, icon }) {
          const saved = icon === null ? null : toSaved(icon);

          yield* updateOne(
            machineId,
            sql`update machines set custom_icon_json = ${saved && encodeIcon(saved.icon)} where id = ${machineId} returning id`,
          );
          yield* sql`delete from machine_images where machine_id = ${machineId}`;

          if (saved?.image) {
            yield* sql`insert into machine_images ${sql.insert({
              machine_id: machineId,
              id: saved.icon.id,
              media_type: saved.image.mediaType,
              data: saved.image.data,
            })}`;
          }
        }, sql.withTransaction),
        setGroup: Effect.fn("MachineStore.setGroup")(({ machineId, groupId }) =>
          updateOne(
            machineId,
            sql`update machines set group_id = ${groupId} where id = ${machineId} returning id`,
          ),
        ),
        setPurpose: Effect.fn("MachineStore.setPurpose")(({ machineId, purpose }) =>
          updateOne(
            machineId,
            sql`update machines set purpose = ${purpose} where id = ${machineId} returning id`,
          ),
        ),
        setSshName: Effect.fn("MachineStore.setSshName")(({ machineId, sshName }) =>
          updateOne(
            machineId,
            sql`update machines set ssh_name = ${sshName} where id = ${machineId} returning id`,
          ),
        ),
        setFleetStats: Effect.fn("MachineStore.setFleetStats")(
          ({ machineId, includeInFleetStats }) =>
            updateOne(
              machineId,
              sql`update machines set include_in_fleet_stats = ${includeInFleetStats} where id = ${machineId} returning id`,
            ),
        ),
        setLinks: Effect.fn("MachineStore.setLinks")(({ machineId, links }) =>
          updateOne(
            machineId,
            sql`update machines set links_json = ${encodeLinks(links)} where id = ${machineId} returning id`,
          ),
        ),
        setFeature: Effect.fn("MachineStore.setFeature")(({ machineId, feature, enabled }) =>
          updateOne(
            machineId,
            sql`update machines set ${sql(featureColumns[feature])} = ${enabled} where id = ${machineId} returning id`,
          ),
        ),
        setDiskFigure: Effect.fn("MachineStore.setDiskFigure")(({ machineId, figure }) =>
          updateOne(
            machineId,
            sql`update machines set disk_figure_json = ${encodeDiskFigure(figure)} where id = ${machineId} returning id`,
          ),
        ),
        findImage: Effect.fn("MachineStore.findImage")((id) =>
          sql`select media_type as "mediaType", data from machine_images where id = ${id} limit 1`.pipe(
            Effect.flatMap(decodeImages),
            Effect.map(([image]) => Option.fromUndefinedOr(image)),
          ),
        ),
        setDiscoveryRoots: Effect.fn("MachineStore.setDiscoveryRoots")(({ machineId, roots }) =>
          updateOne(
            machineId,
            sql`update machines set discovery_roots_json = ${encodeRoots(roots)} where id = ${machineId} returning id`,
          ),
        ),
        recordTrash: Effect.fn("MachineStore.recordTrash")(function* ({ machineId, items }) {
          const [machine] =
            yield* sql`select trash_json from machines where id = ${machineId} for no key update`.pipe(
              Effect.flatMap(decodeTrash),
            );

          const firstSeen = new Map(
            machine?.trash_json.map(({ id, firstSeenAt }) => [id, firstSeenAt]),
          );

          const reportedAt = yield* DateTime.now;

          const trash = items.map((item) => ({
            ...item,
            firstSeenAt: firstSeen.get(item.id) ?? reportedAt,
          }));

          yield* sql`update machines set trash_json = ${encodeTrash(trash)} where id = ${machineId}`;
        }, sql.withTransaction),
        setArchiveFolder: Effect.fn("MachineStore.setArchiveFolder")(({ machineId, folder }) =>
          updateOne(
            machineId,
            sql`update machines set archive_folder = ${folder} where id = ${machineId} returning id`,
          ),
        ),
        recordT3CodeVersion: Effect.fn("MachineStore.recordT3CodeVersion")(
          ({ machineId, version }) =>
            sql`update machines set t3_code_version = ${version}
              where id = ${machineId} and t3_code_version is distinct from ${version}
              returning id`,
          Effect.map((changed) => changed.length > 0),
        ),
        recordCodingAgents: Effect.fn("MachineStore.recordCodingAgents")(
          ({ machineId, programs }) => {
            const reported = encodeCodingAgents(programs);

            return sql`update machines set coding_agents_json = ${reported}
              where id = ${machineId} and coding_agents_json is distinct from ${reported}
              returning id`;
          },
          Effect.map((changed) => changed.length > 0),
        ),
        changeAgentUpdate: Effect.fn("MachineStore.changeAgentUpdate")(function* (
          machineId,
          change,
        ) {
          const [machine] =
            yield* sql`select * from machines where id = ${machineId} for update`.pipe(
              Effect.flatMap(toRecords),
            );

          if (machine === undefined) {
            return false;
          }

          const update = change(machine);

          if (update === machine.update) {
            return false;
          }

          yield* sql`update machines
            set agent_update_json = ${update === null ? null : encodeAgentUpdate(update)}
            where id = ${machineId}`;

          return true;
        }, sql.withTransaction),
        recordCollectionCounts: Effect.fn("MachineStore.recordCollectionCounts")(
          ({ machineId, counts }) =>
            sql`update machines set session_counts_json = ${encodeCollectionCounts(counts)}
              where id = ${machineId}
                and session_counts_json is distinct from ${encodeCollectionCounts(counts)} returning owner`,
          Effect.flatMap(decodeOwners),
          Effect.map(([updated]) => ({ changedFor: updated?.owner ?? null })),
        ),
        setSessionCollection: Effect.fn("MachineStore.setSessionCollection")(
          ({ machineId, tool, enabled }) =>
            updateOne(
              machineId,
              enabled
                ? sql`update machines set uncollected_tools = array_remove(uncollected_tools, ${tool}) where id = ${machineId} returning id`
                : sql`update machines set uncollected_tools = array_append(array_remove(uncollected_tools, ${tool}), ${tool}) where id = ${machineId} returning id`,
            ),
        ),
        remove: Effect.fn("MachineStore.remove")((machineId) =>
          updateOne(machineId, sql`delete from machines where id = ${machineId} returning id`),
        ),
      };
    }),
  );
}
