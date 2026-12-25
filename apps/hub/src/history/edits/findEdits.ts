import { Effect, Order, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { SessionId } from "@fleetfrog/protocol/domain/history";

import { latestCopy } from "../copies/conversationCopies.ts";
import { isoTime } from "../sessionHeader.ts";
import { readableBy } from "../visibleHistory.ts";
import { readKnownRoots } from "./knownRoots.ts";
import { latestFirst, madeEdits, recordedFiles } from "./recordedFiles.ts";

import type { HistoryReader } from "../visibleHistory.ts";

const Edit = Schema.Struct({
  session: SessionId,
  latest: Schema.NullOr(SessionId),
  activeAt: Schema.NullOr(Schema.Finite),
  machine: Schema.String,
  path: Schema.String,
  at: Schema.NullOr(Schema.String),
  event: Schema.NullOr(Schema.Int),
  call: Schema.NullOr(Schema.String),
});

type Edit = typeof Edit.Type;

const decodeEdits = Schema.decodeUnknownEffect(Schema.Array(Edit));

const withoutStart = (path: string) => path.replace(/^(?:~|\.)?\/+/u, "");

const lastEditsEndingWith = Effect.fnUntraced(function* (
  reader: HistoryReader,
  ends: readonly string[],
) {
  const sql = yield* SqlClient.SqlClient;
  const names = ends.map((end) => end.slice(end.lastIndexOf("/") + 1));

  return yield* sql`with named as materialized (
      select * from history_activity a
      where a.owner=${reader.owner} and ${madeEdits(sql)}
        and edited_file_names(a.details) && ${names}::text[]
    )
    select distinct on (a.session,f.path)
      a.session,${latestCopy(sql, reader, "s")} as latest,
      extract(epoch from s.active_at)::float8 as "activeAt",s.machine,f.path,${isoTime(sql, sql`a.at`)} as at,a.event,a.call
    from ${recordedFiles(sql, sql`named`)}
    where ${readableBy(sql, reader, "s")}
      and exists(select 1 from unnest(${ends}::text[]) wanted
        where right('/' || f.path,length(wanted)+1)='/' || wanted)
    order by a.session,f.path,${latestFirst(sql)}`.pipe(Effect.flatMap(decodeEdits));
});

const byTime = Order.make<Edit>(
  (left, right) =>
    Order.String(left.at ?? "", right.at ?? "") ||
    Order.Number(left.event ?? -1, right.event ?? -1),
);

const byCopy = Order.make<Edit>(
  (left, right) =>
    Order.Boolean(left.latest === null, right.latest === null) ||
    Order.Number(left.activeAt ?? 0, right.activeAt ?? 0) ||
    Order.String(left.session, right.session),
);

function lastOf(
  edits: Iterable<Edit>,
  order: Order.Order<Edit>,
  key: (edit: Edit) => typeof SessionId.Type,
) {
  const last = new Map<typeof SessionId.Type, Edit>();

  for (const edit of edits) {
    const earlier = last.get(key(edit));

    if (earlier === undefined || order(edit, earlier) >= 0) {
      last.set(key(edit), edit);
    }
  }

  return last;
}

const lastInEachSession = (edits: readonly Edit[]) =>
  lastOf(edits, byTime, ({ session }) => session);

export function onceInEachConversation(edits: FoundEdits): FoundEdits {
  const shown = lastOf(edits.values(), byCopy, ({ session, latest }) => latest ?? session);

  return new Map([...shown.values()].map((edit) => [edit.session, edit]));
}

export const findEdits = Effect.fnUntraced(function* (reader: HistoryReader, asked: string) {
  const path = asked.trim();
  const end = withoutStart(path);

  if (!path.startsWith("/")) {
    return lastInEachSession(yield* lastEditsEndingWith(reader, [end]));
  }

  const wanted = (yield* readKnownRoots(reader, [path])).locateAnywhere(path);

  const candidates = yield* lastEditsEndingWith(reader, [
    end,
    ...wanted.map(({ inside }) => inside),
  ]);

  const { locate } = yield* readKnownRoots(
    reader,
    candidates.map((edit) => edit.path),
  );

  return lastInEachSession(
    candidates.filter((edit) => {
      const found = locate(edit.machine, edit.path);

      return (
        edit.path === path ||
        wanted.some(
          ({ repository, inside }) => found?.repository === repository && found.inside === inside,
        )
      );
    }),
  );
});

export type FoundEdits = Effect.Success<ReturnType<typeof findEdits>>;
