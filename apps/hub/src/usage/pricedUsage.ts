import { rates } from "./prices.ts";

import type { SqlClient } from "effect/sql";

const ratesJson = JSON.stringify(rates);
const dateSuffix = String.raw`-\d{4}-?\d{2}-?\d{2}$`;

export function pricedUsage(sql: SqlClient.SqlClient) {
  return sql`select u.*,
      (u.input*p.input+u.cache_read*p."cacheRead"+(u.cache_write-u.cache_write_hour)*p."cacheWrite"
        +u.cache_write_hour*p."cacheWriteHour"+u.output*p.output)/1000000 as cost,
      (u.cache_read*(p.input-p."cacheRead")-(u.cache_write-u.cache_write_hour)*(p."cacheWrite"-p.input)
        -u.cache_write_hour*(p."cacheWriteHour"-p.input))/1000000 as saving,
      case when p.model is null then u.input+u.cache_read+u.cache_write+u.output else 0 end as unpriced
    from history_usage u left join jsonb_to_recordset(${ratesJson}::jsonb) as p(
      model text,speed text,"promptOver" integer,input numeric,"cacheRead" numeric,
      "cacheWrite" numeric,"cacheWriteHour" numeric,output numeric
    ) on p.model=regexp_replace(u.model,${dateSuffix},'')
      and p.speed=coalesce(u.speed,'standard') and p."promptOver"=u.prompt_over`;
}
