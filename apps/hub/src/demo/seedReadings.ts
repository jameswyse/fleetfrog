import { DateTime, Duration, Effect } from "effect";
import { SqlClient } from "effect/sql";

import { readingRanges } from "@fleetfrog/protocol/domain/machineReading";
import { usageShares } from "@fleetfrog/protocol/domain/usageShares";

import { machineInfo, sampleUsage } from "./demoWorld.ts";

import type { MachineId } from "@fleetfrog/protocol/domain/machine";

import type { DemoMachine } from "./demoFleetData.ts";

function pastTimes(now: DateTime.Utc) {
  const { hour, day, week } = readingRanges;
  const end = DateTime.toEpochMillis(now);

  const times = [hour, day, week].flatMap(({ length, step }) => {
    const every = Duration.toMillis(step);
    const count = Math.floor(Duration.toMillis(length) / every);

    return Array.from({ length: count }, (_, index) => end - (index + 1) * every);
  });

  return [...new Set(times)].map((time) => DateTime.makeUnsafe(time));
}

export const seedReadings = Effect.fn("seedReadings")(function* ({
  machineId,
  spec,
  agentVersion,
}: {
  readonly machineId: MachineId;
  readonly spec: DemoMachine;
  readonly agentVersion: string;
}) {
  const sql = yield* SqlClient.SqlClient;
  const now = yield* DateTime.now;
  const { system } = machineInfo(spec, now, agentVersion);

  const [latest, ...earlier] = pastTimes(now).map((at) => ({
    machine_id: machineId,
    at: DateTime.formatIso(at),
    ...usageShares(sampleUsage(spec, at), system, { _tag: "AllDisks" }),
  }));

  if (latest !== undefined) {
    yield* sql`insert into machine_readings ${sql.insert([latest, ...earlier])}`;
  }
});
