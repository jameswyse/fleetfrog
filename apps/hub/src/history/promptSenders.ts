import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { PromptSender } from "@fleetfrog/protocol/domain/history";

import { promptSender, readTime } from "./sessionSummary.ts";
import { startersInThread } from "./startersInThread.ts";
import { readableBy } from "./visibleHistory.ts";

import type { HistoryReader } from "./visibleHistory.ts";

interface RecordedPrompt {
  readonly ordinal: number;
  readonly at: string | null;
  readonly body: string;
}

const [FromAgent] = PromptSender.members;

const decodeSessions = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ ordinal: Schema.Int, session: FromAgent.fields.session })),
);

const findSessions = Effect.fnUntraced(function* (
  reader: HistoryReader,
  threads: ReadonlyArray<{
    readonly ordinal: number;
    readonly at: string | null;
    readonly thread: string;
  }>,
) {
  const sql = yield* SqlClient.SqlClient;

  const starters = startersInThread(sql, {
    candidates: sql`select s.session,s.started_at,s.active_at,s.fork_seen_at,s.responded_at,t.current
      from history_threads t join history_sessions s using(owner,session)
      where t.owner=${reader.owner} and t.thread=sent.thread`,
    at: sql`sent.at`,
  });

  return yield* sql`select sent.ordinal,
      json_build_object('session',s.session,'title',s.title,'tool',s.tool) as session
    from jsonb_to_recordset(${JSON.stringify(threads)}::jsonb)
      as sent(ordinal integer,thread text,at timestamptz)
    cross join lateral ${starters} starters
    join retained_history_sessions s
      on s.session=starters.known and ${readableBy(sql, reader, "s")}`.pipe(
    Effect.flatMap(decodeSessions),
  );
});

export const readPromptSenders = Effect.fnUntraced(function* (
  reader: HistoryReader,
  prompts: ReadonlyArray<RecordedPrompt>,
) {
  const senders = prompts.flatMap(({ ordinal, at, body }) => {
    const sender = promptSender(body);

    return sender === null ? [] : [{ ordinal, at: readTime(at), sender }];
  });

  const threads = senders.flatMap(({ ordinal, at, sender }) =>
    sender.kind === "agent" && sender.thread !== null
      ? [{ ordinal, at, thread: sender.thread }]
      : [],
  );

  const found = threads.length === 0 ? [] : yield* findSessions(reader, threads);
  const sessions = new Map(found.map(({ ordinal, session }) => [ordinal, session]));

  return new Map(
    senders.map(({ ordinal, sender: { kind, app } }): [number, PromptSender] => [
      ordinal,
      kind === "app" ? { kind, app } : { kind, app, session: sessions.get(ordinal) ?? null },
    ]),
  );
});
