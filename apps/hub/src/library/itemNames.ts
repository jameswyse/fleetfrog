import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { mostNamesRead, NamedItem } from "@fleetfrog/protocol/dashboard/foundNames";

import { isWhole, latestVersion, openLibrary } from "./openLibrary.ts";

import type { Statement } from "effect/sql";

import type { UserId } from "@fleetfrog/protocol/domain/user";

import type { TitleMatch } from "../names/titleMatch.ts";

const decodeItems = Schema.decodeUnknownEffect(Schema.Array(NamedItem));

const selectItems = Effect.fnUntraced(function* (
  owner: UserId,
  { chosen, order }: Record<"chosen" | "order", Statement.Fragment>,
) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`with ${openLibrary(sql, { owner, projects: "all" })}
    select i.id as item,i.title,i.project,v.kind,shown.icon
    from items i join library_items shown on shown.id=i.id ${latestVersion(sql)}
    where ${isWhole(sql)} and not i.in_trash and ${chosen}
    order by ${order} limit ${mostNamesRead}`.pipe(Effect.flatMap(decodeItems));
});

export const findItems = Effect.fnUntraced(function* (
  owner: UserId,
  { matches, closestFirst }: TitleMatch,
) {
  const sql = yield* SqlClient.SqlClient;

  return yield* selectItems(owner, {
    chosen: sql`not i.in_archive and ${matches(sql`i.title`)}`,
    order: sql`${closestFirst(sql`i.title`)},c.at desc`,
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
