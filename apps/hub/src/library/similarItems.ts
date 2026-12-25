import { Array, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { SimilarItem, type LibrarySave } from "@fleetfrog/protocol/library/libraryItem";

import { limitReads } from "../history/searchText.ts";
import { isoTime } from "../history/sessionHeader.ts";
import { transaction } from "../persistence/transaction.ts";
import { isArchived } from "./archivedItems.ts";

import type { Statement } from "effect/sql";

import type { UserId } from "@fleetfrog/protocol/domain/user";

const mostListed = 3;
const closeEnough = 0.4;
const longestLook = 500;

const decodeSimilar = Schema.decodeUnknownEffect(Schema.Array(SimilarItem));

export const findSimilar = Effect.fn("Library.findSimilar")(
  function* (owner: UserId, { title, project }: Extract<LibrarySave["to"], { _tag: "New" }>) {
    const sql = yield* SqlClient.SqlClient;
    yield* limitReads(longestLook);

    const withoutProject = (text: Statement.Fragment) => sql`replace(lower(${text}),p.name,'')`;

    const found = yield* sql`with p as (
        select coalesce((select lower(saved::json->>'name') from projects
          where owner=${owner} and project_id=${project}),'') as name
      )
      select i.id as item,i.title,v.number as version,${isoTime(sql, sql`v.saved_at`)} as "savedAt"
      from p cross join library_items i
      cross join lateral (
        select number,saved_at from library_versions
        where item_id=i.id and number is not null and trashed_at is null
        order by number desc limit 1
      ) v
      cross join lateral (
        select public.similarity(${withoutProject(sql`i.title`)},${withoutProject(sql`${title}::text`)}) as score
      ) s
      where i.owner=${owner} and i.project_id is not distinct from ${project}
        and i.trashed_at is null and not ${isArchived(sql)} and s.score>=${closeEnough}
      order by s.score desc,v.saved_at desc limit ${mostListed}`.pipe(
      Effect.flatMap(decodeSimilar),
    );

    return Array.isReadonlyArrayNonEmpty(found) ? { similar: found } : {};
  },
  transaction,
  Effect.catchTag("StorageUnavailable", () => Effect.succeed({})),
);
