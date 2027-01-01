import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { InstalledSkills } from "@fleetfrog/protocol/skills/installedSkills";

import { AgentSessions } from "../agents/agentSessions.ts";
import { ChangeNotices } from "../dashboard/changeNotices.ts";
import { JsonColumn } from "../persistence/database.ts";
import { logStorageFailure } from "../persistence/storageFailure.ts";
import { readPublishedPiece, readPublished } from "./skillStorage.ts";

const Report = JsonColumn(Schema.toType(InstalledSkills));
const encodeReport = Schema.encodeSync(Report);

const decodeIds = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ id: MachineId })));
const decodeOwners = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ owner: UserId })));

const decodeReports = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      machineId: MachineId,
      report: Report,
      checkedAt: Schema.DateTimeUtcFromDate,
    }),
  ),
);

export const readMachineSkills = Effect.fnUntraced(function* (owner: UserId) {
  const sql = yield* SqlClient.SqlClient;

  const machines = yield* sql`select id from machines where owner=${owner} order by id`.pipe(
    Effect.flatMap(decodeIds),
  );

  const reports = yield* sql`select s.machine_id as "machineId",s.report_json as report,
      s.checked_at as "checkedAt"
    from machine_skills s join machines m on m.id=s.machine_id
    where m.owner=${owner} order by s.machine_id`.pipe(Effect.flatMap(decodeReports));

  return { machines: machines.map(({ id }) => id), reports };
});

const machineOwner = Effect.fnUntraced(function* (machine: MachineId) {
  const sql = yield* SqlClient.SqlClient;

  const [found] =
    yield* sql`select owner from machines where id=${machine} and owner is not null`.pipe(
      Effect.flatMap(decodeOwners),
    );

  return found?.owner ?? null;
});

export const skillListFor = Effect.fn("Skills.listFor")(function* (machine: MachineId) {
  const owner = yield* machineOwner(machine);
  const published = owner && (yield* readPublished(owner));

  return published
    ? {
        version: published.number,
        checksum: published.checksum,
        items: published.items.map(({ name, checksum, files }) => ({ name, checksum, files })),
      }
    : null;
});

export const skillContentsFor = Effect.fn("Skills.contentsFor")(function* (
  machine: MachineId,
  checksum: string,
  offset: number,
) {
  const owner = yield* machineOwner(machine);

  return owner ? yield* readPublishedPiece(owner, checksum, offset) : null;
});

export const recordMachineSkills = Effect.fn("Skills.recordMachine")(function* (
  machine: MachineId,
  report: InstalledSkills,
) {
  const sql = yield* SqlClient.SqlClient;
  const notices = yield* ChangeNotices;
  const owner = yield* machineOwner(machine);

  yield* sql`insert into machine_skills(machine_id,report_json,checked_at)
    values (${machine},${encodeReport(report)},now())
    on conflict (machine_id) do update
      set report_json=excluded.report_json,checked_at=excluded.checked_at`;

  if (owner) {
    yield* notices.publish(owner, ["skills"]);
  }
});

export const sendToMachines = Effect.fn("Skills.sendToMachines")(function* (owner: UserId) {
  const sql = yield* SqlClient.SqlClient;
  const sessions = yield* AgentSessions;

  const machines = yield* sql`select id from machines where owner=${owner}`.pipe(
    Effect.flatMap(decodeIds),
  );

  yield* Effect.forEach(machines, ({ id }) => sessions.reconfigure(id), { discard: true });
}, Effect.catch(logStorageFailure));
