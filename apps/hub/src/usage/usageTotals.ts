import type { SqlClient, Statement } from "effect/sql";

import type { ModelResponse } from "./modelResponses.ts";

export type UsageAmounts = Omit<ModelResponse, "key" | "at" | "reports">;

interface UsageTotal<Group> extends UsageAmounts {
  readonly group: Group;
}

export function totalsBy<Response extends UsageAmounts, Group extends string | number>(
  responses: readonly Response[],
  groupOf: (response: Response) => Group,
) {
  const totals = new Map<string, UsageTotal<Group>>();

  for (const response of responses) {
    const { model, speed, promptOver } = response;
    const group = groupOf(response);
    const key = JSON.stringify([group, model, speed, promptOver]);
    const prior = totals.get(key);

    totals.set(key, {
      group,
      model,
      speed,
      promptOver,
      input: response.input + (prior?.input ?? 0),
      cacheRead: (response.cacheRead ?? 0) + (prior?.cacheRead ?? 0),
      cacheWrite: response.cacheWrite + (prior?.cacheWrite ?? 0),
      cacheWriteHour: response.cacheWriteHour + (prior?.cacheWriteHour ?? 0),
      output: response.output + (prior?.output ?? 0),
      reasoning:
        response.reasoning === null
          ? (prior?.reasoning ?? null)
          : response.reasoning + (prior?.reasoning ?? 0),
    });
  }

  return [...totals.values()];
}

export function usageFromJson(
  sql: SqlClient.SqlClient,
  rows: Statement.Fragment,
  group: Statement.Fragment,
) {
  return sql`select "group",model,speed,"promptOver" as prompt_over,input,"cacheRead" as cache_read,
      "cacheWrite" as cache_write,"cacheWriteHour" as cache_write_hour,output,reasoning
    from jsonb_to_recordset(${rows}) as t(
      "group" ${group},model text,speed text,"promptOver" integer,
      input bigint,"cacheRead" bigint,"cacheWrite" bigint,"cacheWriteHour" bigint,
      output bigint,reasoning bigint
    )`;
}

export function usageRows(
  sql: SqlClient.SqlClient,
  totals: ReadonlyArray<UsageTotal<string | number>>,
  group: Statement.Fragment,
) {
  return usageFromJson(sql, sql`${JSON.stringify(totals)}::jsonb`, group);
}
