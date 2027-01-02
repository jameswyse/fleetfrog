import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { SessionPage } from "@fleetfrog/protocol/domain/history";

import { latestCopy } from "./copies/conversationCopies.ts";
import { startedBy, startedSessions } from "./sessionHeader.ts";
import { visibleHistory } from "./visibleHistory.ts";

import type { SessionId } from "@fleetfrog/protocol/domain/history";

import type { HistoryReader } from "./visibleHistory.ts";

const decodeSessions = Schema.decodeUnknownEffect(Schema.Array(SessionPage.fields.session));

export const openSession = Effect.fnUntraced(function* (
  reader: HistoryReader,
  session: typeof SessionId.Type,
) {
  const sql = yield* SqlClient.SqlClient;
  const visible = yield* visibleHistory(reader);

  const [header] =
    yield* sql`select project,matched_project as "matchedProject",tool,native_session as "nativeSession",
     coalesce(required_projects,'{}') as "requiredProjects",machine,events,numbering,events<target as incomplete,ended_short as "endedShort",
     title,${latestCopy(sql, reader, "s")} as latest,${startedBy(sql, reader)},started_sessions.*
   from retained_history_sessions s cross join ${startedSessions(sql, reader)}
   where ${visible} and s.session=${session}
   ${reader.repeatableRead ? sql`` : sql`for share of s`}`.pipe(Effect.flatMap(decodeSessions));

  return header ?? (yield* new Denied());
});
