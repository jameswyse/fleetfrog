import { Speed } from "@fleetfrog/protocol/domain/history";
import { dateSuffix, promptSteps } from "@fleetfrog/protocol/domain/modelPrices";

import { rates } from "./prices.ts";

import type { SqlClient, Statement } from "effect/sql";

const ratesJson = JSON.stringify(rates);
const everyRate = [Speed.literals, [0, ...promptSteps]] as const;

function modelRates(sql: SqlClient.SqlClient) {
  const [speeds, steps] = everyRate;

  const adminPrices = sql`jsonb_to_recordset(
    (select prices_json from settings where id=1)::jsonb
  ) as a(model text,input numeric,output numeric,"cacheRead" numeric,"cacheWrite" numeric)`;

  return sql`select * from jsonb_to_recordset(${ratesJson}::jsonb) as r(
      model text,speed text,factor numeric,"promptOver" integer,input numeric,"cacheRead" numeric,
      "cacheWrite" numeric,"cacheWriteHour" numeric,output numeric
    ) where not exists (select 1 from ${adminPrices} where a.model=r.model)
    union all
    select a.model,speed,1,step,a.input,coalesce(a."cacheRead",a.input),
      coalesce(a."cacheWrite",a.input),coalesce(a."cacheWrite",a.input),a.output
    from ${adminPrices} cross join unnest(${speeds}::text[]) as speed
      cross join unnest(${steps}::integer[]) as step`;
}

export function pricedUsage(
  sql: SqlClient.SqlClient,
  usage: Statement.Fragment = sql`history_usage u`,
) {
  const write = sql`(u.cache_write-u.cache_write_hour)*p."cacheWrite"+u.cache_write_hour*p."cacheWriteHour"`;
  const readSaving = sql`u.cache_read*(p.input-p."cacheRead")`;
  const writeSaving = sql`u.cache_write*p.input-(${write})`;

  return sql`select u.*,p.factor,
      u.input*p.input as input_cost,u.cache_read*p."cacheRead" as read_cost,
      ${write} as write_cost,u.output*p.output as output_cost,
      ${readSaving} as read_saving,${writeSaving} as write_saving,
      (u.input*p.input+u.cache_read*p."cacheRead"+u.output*p.output+
        coalesce(${write},0))/1000000 as cost,
      (${readSaving}+coalesce(${writeSaving},0))/1000000 as saving,
      case when p.model is null then u.input+u.cache_read+u.cache_write+u.output
        when p."cacheWrite" is null then u.cache_write else 0 end as unpriced
    from ${usage} left join (${modelRates(sql)}) p
      on p.model=regexp_replace(u.model,${dateSuffix},'')
      and p.speed=coalesce(u.speed,'standard') and p."promptOver"=u.prompt_over
      and (p."cacheWrite" is not null or u.input+u.cache_read+u.output>0)`;
}
