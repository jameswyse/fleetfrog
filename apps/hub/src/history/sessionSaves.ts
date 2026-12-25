import { Array, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { SessionId, SessionSave } from "@fleetfrog/protocol/domain/history";

import { openItems } from "../library/libraryAccess.ts";
import { versionReceipt } from "../library/readLibrary.ts";
import { recordReceipt } from "../projects/recordSource.ts";
import { conversationSessions } from "./copies/conversationCopies.ts";
import { readableSource, receiptPlace } from "./receiptSources.ts";
import { isoTime } from "./sessionHeader.ts";
import { readableBy } from "./visibleHistory.ts";

import type { HistoryReader } from "./visibleHistory.ts";

const decodeFamily = Schema.decodeUnknownEffect(
  Schema.NonEmptyArray(Schema.Struct({ session: SessionId })),
);

const decodeShown = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ id: Schema.String })));

const decodeSaves = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ thing: Schema.String, save: SessionSave })),
);

const readFamily = Effect.fnUntraced(function* (
  reader: HistoryReader,
  session: typeof SessionId.Type,
) {
  const sql = yield* SqlClient.SqlClient;

  const family = yield* sql`with recursive family as (
      select unnest(${conversationSessions(sql, reader, "s")}) as session
      from retained_history_sessions s where s.session=${session} and ${readableBy(sql, reader, "s")}
      union
      select s.session from retained_history_sessions s join family f on s.parent=f.session
      where ${readableBy(sql, reader, "s")}
    )
    select session from family`.pipe(Effect.flatMap(decodeFamily));

  return family.map((member) => member.session);
});

const findShown = Effect.fnUntraced(function* (
  { owner }: HistoryReader,
  family: ReadonlyArray<typeof SessionId.Type>,
) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`select distinct substring(key from '[^:]+$') as id
    from history_events,unnest(record_receipts) key
    where owner=${owner} and session=any(${family}::uuid[]) and record_receipts is not null`.pipe(
    Effect.flatMap(decodeShown),
  );
});

export const readSaves = Effect.fnUntraced(function* (
  reader: HistoryReader,
  session: typeof SessionId.Type,
) {
  const sql = yield* SqlClient.SqlClient;
  const family = yield* readFamily(reader, session);
  const shown = yield* findShown(reader, family);

  if (!Array.isReadonlyArrayNonEmpty(shown)) {
    return [];
  }

  const ids = shown.map(({ id }) => id);
  const { owner, projects } = reader;
  const record = recordReceipt(sql);
  const version = versionReceipt(sql);

  const saves = yield* sql`with found as materialized (
      select r.series::text as thing,r.recorded_at as at,${readableSource(sql, reader, record)} as source,
        ${receiptPlace(sql, record, session)} as here,
        jsonb_build_object('kind',r.kind,'title',r.title,'project',r.project_id) ||
        case when r.kind in ('decision','result') then
          jsonb_build_object('record',r.record_id,'confirmed',r.confirmed_at is not null,
            'replaced',exists (select 1 from project_records newer where newer.owner=r.owner
              and newer.project_id=r.project_id and newer.series=r.series
              and newer.sequence>r.sequence and newer.title is not null))
        else jsonb_build_object('problem',(select first.record_id from project_records first
          where first.owner=r.owner and first.project_id=r.project_id and first.series=r.series
          order by first.sequence limit 1)) end as save
      from project_records r where r.owner=${owner} and r.record_id=any(${ids}::uuid[])
        and r.title is not null and r.kind<>'dismissed'
        ${projects === "all" ? sql`` : sql`and r.project_id=any(${projects}::text[])`}
      union all
      select i.id::text,v.saved_at,${readableSource(sql, reader, version)},
        ${receiptPlace(sql, version, session)},
        jsonb_build_object('kind','library','title',i.title,'item',i.id,
          'version',v.number,'replaced',exists (select 1 from library_versions newer
            where newer.item_id=i.id and newer.number>v.number and newer.trashed_at is null))
      from library_versions v join library_items i on i.id=v.item_id
      where v.save_id=any(${ids}::uuid[]) and v.number is not null and v.trashed_at is null
        and i.trashed_at is null and ${openItems(sql, reader)}
    ), mine as (
      select *,count(*) over (partition by thing) as versions,
        row_number() over (partition by thing order by at desc) as latest
      from found where (source->>'session')::uuid=any(${family}::uuid[])
    )
    select thing,save || jsonb_build_object('versions',versions,'at',${isoTime(sql, sql`at`)},'source',
      case when here is null then source::jsonb
        else jsonb_build_object('session',${session}::uuid,'from',here,'numbering',
          (select numbering from retained_history_sessions where session=${session}))
      end) as save
    from mine where latest=1 order by at`.pipe(Effect.flatMap(decodeSaves));

  return saves.map(({ save }) => save);
});
