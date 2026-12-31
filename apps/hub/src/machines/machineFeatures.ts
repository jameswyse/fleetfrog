import { supports } from "@fleetfrog/protocol/domain/agentFeature";

import type { SqlClient } from "effect/sql";

import type { MachineInfo } from "@fleetfrog/protocol/domain/machine";
import type { MachineFeatures } from "@fleetfrog/protocol/domain/machineFeature";

export function chosenAndSupported(chosen: MachineFeatures, info: MachineInfo): MachineFeatures {
  return {
    repositories: chosen.repositories && supports({ info }, "repositories"),
    sessions: chosen.sessions && supports({ info }, "sessions"),
  };
}

export const sharesSessions = (sql: SqlClient.SqlClient, machines: "m" | "machines") =>
  sql`(${sql(`${machines}.has_sessions`)}
    and coalesce(${sql(`${machines}.info_json`)}::jsonb->'supports' @> '"sessions"', true))`;
