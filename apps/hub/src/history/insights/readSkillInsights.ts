import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { SkillInsights } from "@fleetfrog/protocol/domain/insights";

import { rankedExample } from "../activity/activityGroups.ts";
import { chosenCalls } from "../activity/chosenCalls.ts";

import type { InsightsRead } from "@fleetfrog/protocol/domain/insights";

import type { HistoryReader } from "../visibleHistory.ts";

const decodeSkills = Schema.decodeUnknownEffect(SkillInsights);

export const readSkillInsights = Effect.fnUntraced(function* (
  reader: HistoryReader,
  read: InsightsRead,
) {
  const sql = yield* SqlClient.SqlClient;
  const calls = yield* chosenCalls(reader, read, sql`true`, "history_skill_loads");

  return yield* sql`with loads as materialized (
      select c.skill,c.agent,c.machine,c.session,c.ordinal as event,c.numbering,
        c.at,c.characters,c.complete,c.excerpt,c.repeat,c.linkable,c.attachment<>'' as added
      from ${calls.from} where ${calls.areChosen}
    ), sources as (
      select skill,agent,machine,count(*) filter(where not added) as loads from loads group by skill,agent,machine
    ), summary as (
      select skill,(count(*) filter(where not added))::int as loads,count(distinct session)::int as conversations,
        (count(*) filter(where complete or excerpt))::int as measured,sum(characters)::double precision as characters,
        case when bool_and(complete or excerpt or added) and
            count(distinct session) filter(where not added)=count(distinct session)
          then round(sum(characters)::numeric/count(distinct session))::double precision end as average,
        (count(*) filter(where added))::int as additions,
        coalesce(sum(characters) filter(where added),0)::double precision as "addedCharacters",
        case when count(distinct agent) filter(where complete)=1
          then (array_agg(characters order by at,session,event) filter(where complete))[1] end as first,
        (array_agg(characters order by at desc,session desc,event desc) filter(where complete))[1] as latest,
        (array_agg(characters order by at desc,session desc,event desc)
          filter(where agent='codex' and not complete and characters is not null))[1] as minimum,
        count(repeat)::int as repeats,
        (count(*) filter(where repeat='compacted'))::int as compacted,
        (count(*) filter(where repeat='unknown'))::int as unknown,
        case when count(repeat)=0 or bool_or(linkable and repeat is not null) then
          ${rankedExample(sql, sql`case when linkable then case repeat when 'again' then 3 when 'unknown' then 2 when 'compacted' then 1 else 0 end end`)}
        end as example
      from loads group by skill
    )
    select summary.*,s.sources from summary join (
      select skill,json_agg(json_build_object('agent',agent,'machine',machine,'loads',loads)
        order by loads desc,agent,machine) as sources
      from sources group by skill
    ) s using(skill) order by skill`.pipe(Effect.flatMap(decodeSkills));
});
