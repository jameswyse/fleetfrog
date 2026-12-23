import { rates } from "./prices.ts";

import type { SqlClient, Statement } from "effect/sql";

import type { UsageRead } from "@fleetfrog/protocol/domain/usage";

const ratesJson = JSON.stringify(rates);
const dateSuffix = String.raw`-\d{4}-?\d{2}-?\d{2}$`;

export function pricedUsage(
  sql: SqlClient.SqlClient,
  usage: Statement.Fragment = sql`history_usage u`,
) {
  return sql`select u.*,
      (u.input*p.input+u.cache_read*p."cacheRead"+u.output*p.output+
        coalesce((u.cache_write-u.cache_write_hour)*p."cacheWrite"+u.cache_write_hour*p."cacheWriteHour",0)
      )/1000000 as cost,
      (u.cache_read*(p.input-p."cacheRead")-
        coalesce((u.cache_write-u.cache_write_hour)*(p."cacheWrite"-p.input)
          +u.cache_write_hour*(p."cacheWriteHour"-p.input),0)
      )/1000000 as saving,
      case when p.model is null then u.input+u.cache_read+u.cache_write+u.output
        when p."cacheWrite" is null then u.cache_write else 0 end as unpriced
    from ${usage} left join jsonb_to_recordset(${ratesJson}::jsonb) as p(
      model text,speed text,"promptOver" integer,input numeric,"cacheRead" numeric,
      "cacheWrite" numeric,"cacheWriteHour" numeric,output numeric
    ) on p.model=regexp_replace(u.model,${dateSuffix},'')
      and p.speed=coalesce(u.speed,'standard') and p."promptOver"=u.prompt_over
      and (p."cacheWrite" is not null or u.input+u.cache_read+u.output>0)`;
}

export function usagePeriod(
  sql: SqlClient.SqlClient,
  { from, to, timeZone }: Pick<UsageRead, "from" | "to" | "timeZone">,
) {
  return sql`u.start>=(${from}::date - 1)::timestamp at time zone 'UTC'
    and u.start<(${to}::date + 2)::timestamp at time zone 'UTC'
    and (u.start at time zone ${timeZone}::text)::date between ${from}::date and ${to}::date`;
}
