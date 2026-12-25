import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { mostEditedFiles, SessionId } from "@fleetfrog/protocol/domain/history";

import { isEarlierCopy, recordingsOfConversation } from "../copies/conversationCopies.ts";
import { openSession } from "../openSession.ts";
import { isoTime } from "../sessionHeader.ts";
import { readableBy } from "../visibleHistory.ts";
import { findSteps } from "./findSteps.ts";
import { readKnownRoots } from "./knownRoots.ts";
import { latestFirst, madeEdits, recordedFiles } from "./recordedFiles.ts";

import type { EditedFiles, HistoryRead } from "@fleetfrog/protocol/domain/history";

import type { HistoryReader } from "../visibleHistory.ts";

const decodeFiles = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      path: Schema.String,
      machine: Schema.String,
      added: Schema.Finite,
      removed: Schema.Finite,
      session: SessionId,
      numbering: Schema.Int,
      at: Schema.NullOr(Schema.String),
      event: Schema.NullOr(Schema.Int),
      call: Schema.NullOr(Schema.String),
      files: Schema.Int,
    }),
  ),
);

export const readEditedFiles = Effect.fnUntraced(function* (
  reader: HistoryReader,
  { session }: HistoryRead["EditedFiles"],
) {
  const sql = yield* SqlClient.SqlClient;
  yield* openSession(reader, session);
  const recordings = yield* recordingsOfConversation(reader, session);

  const found = yield* sql`with recursive family as (
      (select ${session}::uuid as session
        union select s.session from retained_history_sessions s
        where s.parent=any(${recordings}::uuid[]) and ${readableBy(sql, reader, "s")}
          and not ${isEarlierCopy(sql, reader, "s")})
      union
      select s.session from retained_history_sessions s join family f on s.parent=f.session
      where ${readableBy(sql, reader, "s")}
    ), edits as (
      select f.path,s.machine,f.added,f.removed,a.session,s.numbering,a.at,a.event,a.call,
        row_number() over (partition by s.machine,f.path order by ${latestFirst(sql)}) as place
      from ${recordedFiles(sql, sql`history_activity`)}
      where ${readableBy(sql, reader, "s")} and a.session in (select session from family)
        and a.source='log' and ${madeEdits(sql)}
    )
    select a.path,a.machine,t.added,t.removed,a.session,a.numbering,
      ${isoTime(sql, sql`a.at`)} as at,a.event,a.call,count(*) over ()::integer as files
    from edits a join (
      select machine,path,sum(added) as added,sum(removed) as removed from edits group by machine,path
    ) t using(machine,path)
    where a.place=1 order by ${latestFirst(sql)},a.path limit ${mostEditedFiles}`.pipe(
    Effect.flatMap(decodeFiles),
  );

  const { locate } = yield* readKnownRoots(
    reader,
    found.map(({ path }) => path),
  );

  const stepOf = yield* findSteps(reader.owner, found);

  return {
    files: found.map((edit) => ({
      path: edit.path,
      inside: locate(edit.machine, edit.path)?.inside ?? null,
      added: edit.added,
      removed: edit.removed,
      last: {
        session: edit.session,
        numbering: edit.numbering,
        at: edit.at,
        ordinal: stepOf(edit),
      },
    })),
    more: (found[0]?.files ?? 0) - found.length,
  } satisfies EditedFiles;
});
