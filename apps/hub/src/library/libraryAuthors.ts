import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { CurrentCaller } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { LibraryMaker } from "@fleetfrog/protocol/library/libraryEntries";

import { nearestModel, receiptSessions, receiptSource } from "../history/receiptSources.ts";
import { writtenKey } from "../history/saveWriters.ts";
import { historyReader, readableBy } from "../history/visibleHistory.ts";
import { transaction } from "../persistence/transaction.ts";
import { libraryReader } from "./libraryAccess.ts";
import { latestVersion, openLibrary } from "./openLibrary.ts";

import type { Statement } from "effect/sql";

import type { ProjectSelection } from "@fleetfrog/protocol/dashboard/clientGrants";

export const versionReceipt = (sql: SqlClient.SqlClient) => ({
  owner: sql`c.owner`,
  key: sql`'library:'||c.id`,
  library: { tool: "save" as const, legacy: sql`'library:'||c.item_id||':'||c.id` },
  written: writtenKey(sql, sql`c.id`),
  at: sql`c.started_at`,
});

const savedLabel = (sql: SqlClient.SqlClient, caller: CurrentCaller["Service"]) =>
  caller._tag === "Owner" ? sql`c.client_label` : sql`null`;

export function describeAuthor(
  sql: SqlClient.SqlClient,
  caller: CurrentCaller["Service"],
  { source, reported }: Effect.Success<ReturnType<typeof receiptSource>>,
  grant: Statement.Fragment,
  projects: ProjectSelection,
) {
  const id = projects === "all" ? grant : sql`null`;

  const label = savedLabel(sql, caller);

  return sql`json_build_object('client',${id},'clientLabel',${label},
    'source',case when ${grant} is not null then ${source} end,'reportedOrigin',${reported("c", true, label)})`;
}

export const versionSource = Effect.fnUntraced(function* () {
  const caller = yield* CurrentCaller;
  const sql = yield* SqlClient.SqlClient;
  const sources = yield* receiptSource(caller, versionReceipt(sql));
  const { source, reported } = sources;
  const label = savedLabel(sql, caller);
  const origin = reported("c", true, label);
  const author = describeAuthor(sql, caller, sources, sql`c.saved_by`, yield* caller.projects);

  return {
    source,
    machine: sql`coalesce((${source})->>'machine',${reported("c", false)}->>'machine')`,
    fields: sql`'source',${source},'reportedOrigin',${origin},'savedByLabel',${label}`,
    author,
  };
});

export const currentAuthors = Effect.fnUntraced(function* (archived?: boolean) {
  const sql = yield* SqlClient.SqlClient;
  const caller = yield* CurrentCaller;

  const history = yield* historyReader(caller).pipe(
    Effect.catchTag("Denied", () => Effect.succeed(null)),
  );

  const sessions = history
    ? sql`select saved.link,s.tool,${nearestModel(sql)} as model
    from (${receiptSessions(sql, versionReceipt(sql), null, sql`select * from changes where saved_by is not null`)}) saved
    join retained_history_sessions s using(session) where ${readableBy(sql, history, "s")} and exists(select 1 from changes where saved_by is not null)`
    : sql`select null::uuid as link,null::text as tool,null::text as model where false`;

  const label = savedLabel(sql, caller);
  const origin = history?.projects === "all" ? sql`c.reported_origin` : sql`null::jsonb`;

  return sql`with visible as materialized (
    select i.owner,i.id,i.kept_in,v.change_id from items i ${latestVersion(sql)}
    where not i.in_trash and not i.is_folder ${archived === undefined ? sql`` : sql`and i.in_archive=${archived}`}
  ), changes as materialized (
    select c.id,c.owner,c.saved_by,c.client_label,c.reported_origin,c.started_at,c.item_id from library_changes c
    where c.owner=${caller.owner} and c.id in (select change_id from visible)
  ), sources as materialized (${sessions})
  select i.id,i.kept_in,case
    when c.saved_by is null then jsonb_build_object('kind','person')
    when s.tool is not null then jsonb_build_object('kind','agent','app',s.tool,'model',s.model,'confirmed',true)
    when coalesce(${origin}->>'app',case when ${origin}->>'model' is not null then ${label} end) is not null then
      jsonb_build_object('kind','agent','app',coalesce(${origin}->>'app',${label}),'model',${origin}->>'model','confirmed',false)
    when ${label} is not null then jsonb_build_object('kind','client','label',${label})
    end as maker from visible i join changes c on c.id=i.change_id left join sources s on s.link=c.id`;
});

const decodeAuthors = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ maker: Schema.NullOr(LibraryMaker) })),
);

export const readAuthors = Effect.fn("Library.authors")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const reader = yield* libraryReader;
  const authors = yield* currentAuthors();

  const rows =
    yield* sql`with ${openLibrary(sql, reader)} select distinct maker from (${authors}) a`.pipe(
      Effect.flatMap(decodeAuthors),
    );

  return rows.flatMap((row) => row.maker ?? []);
}, transaction);
