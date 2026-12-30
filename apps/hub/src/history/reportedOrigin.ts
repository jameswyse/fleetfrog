import type { SqlClient } from "effect/sql";

import type { CurrentCaller } from "@fleetfrog/protocol/dashboard/clientRpcs";

import type { HistoryReader } from "./visibleHistory.ts";

export function reportedOrigin(caller: CurrentCaller["Service"]) {
  return caller._tag === "Grant" && caller.reportedOrigin
    ? JSON.stringify(caller.reportedOrigin)
    : null;
}

export function readableOrigin(sql: SqlClient.SqlClient, reader?: HistoryReader) {
  return (alias: string, withName = true) => {
    if (reader?.projects !== "all") {
      return sql`null::jsonb`;
    }

    const origin = sql`${sql(alias)}.reported_origin`;

    return withName
      ? sql`case when ${origin}->>'machine' is null then ${origin} else
      ${origin} || jsonb_build_object('machineName',(select coalesce(m.custom_name,m.info_json::json->>'prettyName',m.info_json::json->>'hostname')
        from machines m where m.id=${origin}->>'machine')) end`
      : origin;
  };
}
