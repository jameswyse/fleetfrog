import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { CurrentCaller } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { LibraryMaker } from "@fleetfrog/protocol/library/libraryEntries";

import { receiptSource } from "../history/receiptSources.ts";
import { writtenKey } from "../history/saveWriters.ts";
import { transaction } from "../persistence/transaction.ts";
import { clientLabel, libraryReader } from "./libraryAccess.ts";
import { isWhole, latestVersion, openLibrary } from "./openLibrary.ts";

import type { Statement } from "effect/sql";

import type { ProjectSelection } from "@fleetfrog/protocol/dashboard/clientGrants";

export const versionReceipt = (sql: SqlClient.SqlClient) => ({
  owner: sql`c.owner`,
  key: sql`'library:'||c.id`,
  library: { tool: "save" as const, legacy: sql`'library:'||c.item_id||':'||c.id` },
  written: writtenKey(sql, sql`c.id`),
  at: sql`c.started_at`,
});

export function describeAuthor(
  sql: SqlClient.SqlClient,
  caller: CurrentCaller["Service"],
  { source, reported }: Effect.Success<ReturnType<typeof receiptSource>>,
  grant: Statement.Fragment,
  projects: ProjectSelection,
) {
  const id = projects === "all" ? grant : sql`null`;

  return sql`json_build_object('client',${id},'clientLabel',${clientLabel(sql, caller, grant)},
    'source',case when ${grant} is not null then ${source} end,'reportedOrigin',${reported("c")})`;
}

export const versionSource = Effect.fnUntraced(function* () {
  const caller = yield* CurrentCaller;
  const sql = yield* SqlClient.SqlClient;
  const sources = yield* receiptSource(caller, versionReceipt(sql));
  const { source, reported } = sources;
  const origin = reported("c");
  const label = clientLabel(sql, caller, sql`c.saved_by`);
  const author = describeAuthor(sql, caller, sources, sql`c.saved_by`, yield* caller.projects);

  const maker = sql`(select case
    when c.saved_by is null then jsonb_build_object('kind','person')
    when a->'source'->>'tool' is not null then jsonb_build_object('kind','agent',
      'app',a->'source'->>'tool','model',a->'source'->>'model','confirmed',true)
    when a->'reportedOrigin'->>'app' is not null then jsonb_build_object('kind','agent',
      'app',a->'reportedOrigin'->>'app','model',a->'reportedOrigin'->>'model','confirmed',false)
    when a->>'clientLabel' is not null then jsonb_build_object('kind','client','label',a->>'clientLabel')
    end from (select ${author} as a offset 0) attribution)`;

  return {
    source,
    machine: sql`coalesce((${source})->>'machine',${reported("c", false)}->>'machine')`,
    fields: sql`'source',${source},'reportedOrigin',${origin},'savedByLabel',${label}`,
    author,
    maker,
  };
});

const decodeAuthors = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ maker: Schema.NullOr(LibraryMaker) })),
);

export const readAuthors = Effect.fn("Library.authors")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const reader = yield* libraryReader;
  const { maker } = yield* versionSource();

  const rows = yield* sql`with ${openLibrary(sql, reader)}, visible as materialized (
    select distinct i.owner,v.change_id from items i ${latestVersion(sql)}
    where not i.in_trash and ${isWhole(sql)}
  )
  select distinct ${maker} as maker from visible i join library_changes c on c.id=i.change_id`.pipe(
    Effect.flatMap(decodeAuthors),
  );

  return rows.flatMap((row) => row.maker ?? []);
}, transaction);
