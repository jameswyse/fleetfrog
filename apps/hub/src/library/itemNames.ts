import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { mostNamesRead, NamedItem } from "@fleetfrog/protocol/dashboard/foundNames";

import { isoTime } from "../history/sessionHeader.ts";
import { isArchived } from "./archivedItems.ts";
import { openItems } from "./libraryAccess.ts";

import type { Statement } from "effect/sql";

import type { UserId } from "@fleetfrog/protocol/domain/user";

import type { TitleMatch } from "../names/titleMatch.ts";

const decodeItems = Schema.decodeUnknownEffect(Schema.Array(NamedItem));

const selectItems = Effect.fnUntraced(function* (
  owner: UserId,
  { chosen, order }: Record<"chosen" | "order", Statement.Fragment>,
) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`select i.id as item,i.title,i.project_id as project,v.kind,
      ${isoTime(sql, sql`v.saved_at`)} as "savedAt"
    from library_items i cross join lateral (
      select kind,saved_at from library_versions
      where item_id=i.id and number is not null and trashed_at is null order by number desc limit 1
    ) v
    where ${openItems(sql, { owner, projects: "all" })} and i.trashed_at is null and ${chosen}
    order by ${order} limit ${mostNamesRead}`.pipe(Effect.flatMap(decodeItems));
});

export const findItems = Effect.fnUntraced(function* (
  owner: UserId,
  { matches, begins }: TitleMatch,
) {
  const sql = yield* SqlClient.SqlClient;

  return yield* selectItems(owner, {
    chosen: sql`not ${isArchived(sql)} and ${matches(sql`i.title`)}`,
    order: sql`${begins(sql`i.title`)} desc,v.saved_at desc`,
  });
});

export const readNamedItems = Effect.fnUntraced(function* (
  owner: UserId,
  items: ReadonlyArray<NamedItem["item"]>,
) {
  const sql = yield* SqlClient.SqlClient;

  return yield* selectItems(owner, {
    chosen: sql`i.id=any(${items}::uuid[])`,
    order: sql`i.id`,
  });
});
