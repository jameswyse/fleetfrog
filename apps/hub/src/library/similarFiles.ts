import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { SimilarItem } from "@fleetfrog/protocol/library/libraryItem";

import { isoTime } from "../history/sessionHeader.ts";

import type { LibraryTree } from "./libraryTree.ts";

const mostListed = 3;
const closeEnough = 0.4;

const decodeSimilar = Schema.decodeUnknownEffect(Schema.Array(SimilarItem));

export const findSimilar = Effect.fn("Library.findSimilar")(function* (
  tree: LibraryTree,
  { names, within }: { readonly names: readonly string[]; readonly within: string | null },
) {
  const sql = yield* SqlClient.SqlClient;
  const base = within === null ? undefined : tree.items.get(within);
  const saved = (id: string) => tree.originals.get(id) !== null;

  const folders = [...tree.items.values()].flatMap(({ id, isFolder }) =>
    isFolder &&
    saved(id) &&
    tree.stateOf(id) === "Current" &&
    !tree.keptAbove(id) &&
    (base === undefined || tree.chainFrom(id).includes(base))
      ? id
      : [],
  );

  const project = base ? tree.chainFrom(base.id).at(-1)?.projectName?.toLowerCase() : undefined;
  const withoutExtension = (name: string) => name.toLowerCase().replace(/\.[^.\s]{1,15}$/u, "");
  const asked = names.map((name) => withoutExtension(name).replaceAll(project ?? "\0", ""));

  return yield* sql`select i.id as item,i.name as title,v.number as version,
      ${isoTime(sql, sql`c.at`)} as "savedAt"
    from library_items i
      cross join lateral (
        select max(public.similarity(
          replace(regexp_replace(lower(i.name),'\\.[^.[:space:]]{1,15}$',''),${project ?? ""},''),
          asked)) as score from unnest(${asked}::text[]) asked
      ) s
      cross join lateral (
        select number,change_id from library_versions
        where item_id=i.id and trashed_at is null and not released order by number desc limit 1
      ) v
      join library_changes c on c.id=v.change_id
    where i.parent_id=any(${folders}::uuid[]) and (not i.is_folder or i.keep_together)
      and i.archived_at is null and i.trashed_at is null and not i.released
      and s.score>=${closeEnough}
    order by s.score desc,c.at desc limit ${mostListed}`.pipe(Effect.flatMap(decodeSimilar));
});
