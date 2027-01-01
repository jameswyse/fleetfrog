import { randomUUID } from "node:crypto";

import { DateTime, Duration, Effect } from "effect";
import { SqlClient } from "effect/sql";

import { alertConditions } from "@fleetfrog/protocol/domain/alert";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";

import { describeDay } from "../alerts/alertAnswer.ts";
import { Alerts } from "../alerts/alerts.ts";
import { checkoutAnswers } from "../alerts/checkoutConditions.ts";
import { machineAnswers, machinePath } from "../alerts/machineConditions.ts";
import { FleetFeed } from "../catalogue/fleetFeed.ts";

import type { AlertCondition, AlertEnding } from "@fleetfrog/protocol/domain/alert";
import type { Fleet } from "@fleetfrog/protocol/domain/fleet";

import type { AlertWording } from "../alerts/alertAnswer.ts";

interface EndedAlert extends AlertWording {
  readonly condition: AlertCondition;
  readonly subject: string;
  readonly hoursAgo: number;
  readonly lasted: Duration.Input;
  readonly because: AlertEnding;
}

function endedAlerts({ machines }: Fleet, now: DateTime.Utc): ReadonlyArray<EndedAlert> {
  const beforeItFilled = describeDay(DateTime.subtract(now, { days: 17 }));
  const server = machines.find(({ purpose }) => purpose !== null && purpose !== "development");
  const computer = machines.find(({ purpose }) => purpose === "development") ?? server;

  if (server === undefined || computer === undefined) {
    return [];
  }

  const onServer = { fixPath: machinePath(server), machineId: server.id };
  const elsewhere = { machineId: null, because: "cleared" } as const;

  return [
    {
      ...elsewhere,
      condition: "backup-failed",
      subject: "bucket",
      title: "Backup to the bucket failed",
      detail: "The bucket didn't answer",
      fixPath: "/settings/backups",
      hoursAgo: 20,
      lasted: "1 day",
    },
    {
      ...onServer,
      condition: "server-offline",
      subject: server.id,
      title: `${machineLabel(server)} is offline`,
      detail: "No contact with its agent",
      hoursAgo: 52,
      lasted: "42 minutes",
      because: "cleared",
    },
    {
      ...elsewhere,
      condition: "integration-not-working",
      subject: "github",
      title: "GitHub isn't working",
      detail: "Reads have kept failing for over an hour",
      fixPath: "/settings/github",
      hoursAgo: 120,
      lasted: "3 hours",
    },
    {
      condition: "disk-nearly-full",
      subject: `${computer.id}//`,
      title: `Disk nearly full on ${machineLabel(computer)}`,
      detail: `Root is 92% full, 38 GB free. Containers grew 46 GB since ${beforeItFilled}`,
      fixPath: machinePath(computer, "disk"),
      machineId: computer.id,
      hoursAgo: 300,
      lasted: "2 days",
      because: "cleared",
    },
    {
      condition: "server-offline",
      subject: "old-press",
      title: "old-press is offline",
      detail: "No contact with its agent",
      fixPath: "/fleet",
      machineId: null,
      hoursAgo: 500,
      lasted: "6 days",
      because: "removed",
    },
  ];
}

export const seedAlerts = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const fleet = yield* FleetFeed.use(({ current }) => current("admin"));
  const now = yield* DateTime.now;
  const since = DateTime.subtract(now, { hours: 7 });

  const ended = endedAlerts(fleet, now);

  for (const { hoursAgo, lasted, because, fixPath, machineId, ...alert } of ended) {
    const endedAt = DateTime.subtract(now, { hours: hoursAgo });

    yield* sql`insert into alerts ${sql.insert({
      ...alert,
      id: randomUUID(),
      level: alertConditions[alert.condition].level,
      path: fixPath,
      machine_id: machineId,
      started_at: DateTime.formatIso(DateTime.subtractDuration(endedAt, lasted)),
      ended_at: DateTime.formatIso(endedAt),
      ended_because: because,
    })}`;
  }

  const answers = [
    ...machineAnswers(fleet, {
      now,
      hubStartedAt: since,
      tailscaleCurrent: true,
      diskGrowth: new Map(),
    }),
    ...checkoutAnswers(fleet),
  ].map((answer) =>
    answer.state === "holds" ? { ...answer, since, after: Duration.zero } : answer,
  );

  const quiet = fleet.machines.find(({ purpose }) => purpose === "storage");

  if (quiet !== undefined) {
    yield* sql`insert into alerts_turned_off ${sql.insert({
      condition: "server-offline",
      subject: quiet.id,
      title: `${machineLabel(quiet)} is offline`,
      machine_id: quiet.id,
    })}`;
  }

  yield* Alerts.use(({ settle }) => settle(answers));
});
