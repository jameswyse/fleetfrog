import { DateTime, Effect, Layer, Queue, Stream } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { AgentSessions } from "../../agents/agentSessions.ts";
import { DashboardPresence } from "../../dashboard/dashboardPresence.ts";
import { DiskUseMeasurements } from "../../machines/diskUseMeasurements.ts";
import { LiveUsage } from "../../machines/liveUsage.ts";
import { MachineStore } from "../../machines/machineStore.ts";
import { TestAgentCertificate } from "../../pairing/testAgentCertificate.ts";
import { PollingStore } from "../../settings/pollingStore.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const machineId = MachineId.make("aaaaaaaa-0000-4000-8000-000000000000");

const info = {
  hostname: "pump",
  prettyName: null,
  platform: "linux",
  homeDirectory: "/home/kit",
  agentVersion: "2.0.0",
  agentRuntime: "rust",
  githubCli: { _tag: "Unavailable", reason: "" },
  system: null,
};

const storedBefore = {
  measuredAt: "2026-12-30T00:00:00.000Z",
  disk: { name: "/", holdsHome: true, totalBytes: 500e9, freeBytes: 100e9, purgeableBytes: 0 },
  sharesBlocks: false,
  groups: [{ kind: "containers", bytes: 20e9, incomplete: false, parts: [] }],
  checkouts: [],
};

const upgrade = upgradedTestDatabase(
  "0189_diskGrowth",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    yield* sql`insert into machines(id,token_hash,info_json,discovery_roots_json,paired_at)
      values (${machineId},'hash',${JSON.stringify(info)},'[]','2026-01-01T00:00:00.000Z')`;
    yield* sql`insert into disk_use(machine_id,measurement_json)
      values (${machineId},${JSON.stringify(storedBefore)})`;
  }),
);

const layer = DiskUseMeasurements.layer.pipe(
  Layer.provideMerge(AgentSessions.layer),
  Layer.provideMerge(
    Layer.mergeAll(
      MachineStore.layer,
      PollingStore.layer,
      DashboardPresence.layer,
      LiveUsage.layer,
      TestAgentCertificate,
    ),
  ),
  Layer.provideMerge(upgrade),
);

test(
  "a scan saved before the upgrade is what the next one is compared with",
  liveEffect(() =>
    Effect.gen(function* () {
      const measurements = yield* DiskUseMeasurements;
      const sessions = yield* AgentSessions;

      assert.equal((yield* measurements.latest(machineId))?.groups[0]?.bytes, 20e9);

      const measuredAt = DateTime.makeUnsafe("2027-01-10T00:00:00.000Z");
      const growth = measurements.growthSince(new Map([[machineId, measuredAt]]));
      assert.equal((yield* growth).size, 0);

      const commands = yield* sessions.connect({
        machineId,
        capabilities: {
          allowedTiers: [],
          policyReadable: true,
          updatesItself: false,
          measuresDiskUse: true,
        },
      });

      const requests = yield* commands.pipe(
        Stream.filter((command) => command._tag === "MeasureDiskUse"),
        Stream.toQueue({ capacity: "unbounded" }),
      );

      yield* measurements.measure(machineId);
      const { requestId } = yield* Queue.take(requests);

      yield* measurements.receive({
        machineId,
        requestId,
        result: {
          _tag: "Measured",
          use: {
            measuredAt,
            disk: {
              name: "/",
              holdsHome: true,
              totalBytes: 500e9,
              freeBytes: 30e9,
              purgeableBytes: 0,
            },
            sharesBlocks: false,
            groups: [{ kind: "containers", bytes: 80e9, incomplete: false, parts: [] }],
            checkouts: [],
          },
        },
      });

      assert.match((yield* growth).get(machineId), {
        grew: { _tag: "Group", kind: "containers" },
        bytes: 60e9,
        since: DateTime.makeUnsafe("2026-12-30T00:00:00.000Z"),
      });
    }).pipe(Effect.scoped, Effect.provide(layer)),
  ),
);
