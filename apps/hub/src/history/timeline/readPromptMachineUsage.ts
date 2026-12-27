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
    select extract(epoch from at-${from}::timestamptz)*1000 as elapsed,cpu,memory
    from machine_readings
    where machine_id=${machine} and at between ${from} and ${timestamp(start + duration)}
      and (cpu is not null or memory is not null)
  ), samples as (
    select round(avg(elapsed)) as "offsetMs",avg(cpu) as cpu,avg(memory) as memory
    from readings group by floor(elapsed / ${Math.ceil((duration + 1) / intervals)})
  )
  select ${machine}::text as "machineId",
    case when count(cpu)>0 then json_build_object('average',avg(cpu),'peak',max(cpu),'readings',count(cpu)) end as cpu,
    case when count(memory)>0 then json_build_object('average',avg(memory),'peak',max(memory),'readings',count(memory)) end as memory,
    (select json_agg(samples order by "offsetMs") from samples) as samples
  from readings having count(*)>0`.pipe(Effect.flatMap(decode));

  return usage;
});
