import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { CurrentCaller } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { PromptMachineUsage } from "@fleetfrog/protocol/domain/history";

import { timestamp } from "./eventTime.ts";

const decode = Schema.decodeUnknownEffect(Schema.Array(PromptMachineUsage));
const intervals = 60;

export const readPromptMachineUsage = Effect.fnUntraced(function* (
  machine: string,
  start: number | null,
  duration: number | null,
) {
  if (start === null || !duration) {
    return undefined;
  }

  const caller = yield* CurrentCaller;

  if (caller._tag === "Grant") {
    const allowed = yield* caller.fleetActions.pipe(
      Effect.as(true),
      Effect.catchTag("Denied", () => Effect.succeed(false)),
    );

    if (!allowed) {
      return undefined;
    }
  }

  const sql = yield* SqlClient.SqlClient;
  const from = timestamp(start);

  const [usage] = yield* sql`with readings as (
    select extract(epoch from at-${from}::timestamptz)*1000 as elapsed,cpu::numeric,memory::numeric,gpu::numeric
    from machine_readings
    where machine_id=${machine} and at between ${from} and ${timestamp(start + duration)}
      and (cpu is not null or memory is not null or gpu is not null)
  ), samples as (
    select round(avg(elapsed)) as "offsetMs",round(avg(cpu),4) as cpu,round(avg(memory),4) as memory,round(avg(gpu),4) as gpu
    from readings group by floor(elapsed / ${Math.ceil((duration + 1) / intervals)})
  )
  select ${machine}::text as "machineId",
    case when count(cpu)>0 then json_build_object('average',round(avg(cpu),4),'peak',round(max(cpu),4),'readings',count(cpu)) end as cpu,
    case when count(memory)>0 then json_build_object('average',round(avg(memory),4),'peak',round(max(memory),4),'readings',count(memory)) end as memory,
    case when count(gpu)>0 then json_build_object('average',round(avg(gpu),4),'peak',round(max(gpu),4),'readings',count(gpu)) end as gpu,
    (select json_agg(samples order by "offsetMs") from samples) as samples
  from readings having count(*)>0`.pipe(Effect.flatMap(decode));

  return usage;
});
