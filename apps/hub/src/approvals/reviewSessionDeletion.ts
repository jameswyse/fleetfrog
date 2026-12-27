import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { SessionId } from "@fleetfrog/protocol/domain/history";

import { conversationRecordings } from "../history/copies/conversationCopies.ts";
import { lockHistory } from "../history/lockHistory.ts";
import { isoTime } from "../history/sessionHeader.ts";
import { setHistoryOwner } from "../history/visibleHistory.ts";
import { transaction } from "../persistence/transaction.ts";
import { showUnseen } from "./untrustedText.ts";

import type { ApprovalFindings } from "@fleetfrog/protocol/dashboard/approvals";
import type { UserId } from "@fleetfrog/protocol/domain/user";

const decodeFamily = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      session: SessionId,
      recording: Schema.Boolean,
      replacing: Schema.Boolean,
      title: Schema.NullOr(Schema.String),
      startedAt: Schema.NullOr(Schema.String),
      chain: Schema.String,
      activity: Schema.NullOr(Schema.String),
      events: Schema.Int,
      target: Schema.Int,
    }),
  ),
);

export const findSession = Effect.fnUntraced(function* (
  owner: UserId,
  session: typeof SessionId.Type,
  lock?: "forDecision",
) {
  const sql = yield* SqlClient.SqlClient;

  if (lock) {
    yield* lockHistory(owner);
  }

  const reader = { owner, projects: "all" } as const;
  yield* setHistoryOwner(sql, reader);
  const recordings = conversationRecordings(sql, reader, sql`s.session=${session}`);

  const members = sql`with recursive copies as (${recordings}), family as (
      select session from copies union
      select h.session from history_sessions h join family f on h.parent=f.session where h.owner=${owner}
    )`;

  if (lock) {
    yield* sql`${members} select h.session from history_sessions h join family using(session)
      where h.owner=${owner} order by h.session for update of h`;
  }

  const family = yield* sql`${members}
    select h.session,c.session is not null as recording,
      exists(select 1 from history_replacements r where r.owner=h.owner and r.session=h.session) as replacing,
      case when h.session=${session} then s.title end as title,
      ${isoTime(sql, sql`s.started_at`)} as "startedAt",
      h.chain,h.activity_chain as activity,h.events,h.target
    from family f join history_sessions h using(session)
    join retained_history_sessions s on s.owner=h.owner and s.session=h.session
    left join copies c on c.session=h.session
    where h.owner=${owner} order by h.session`.pipe(Effect.flatMap(decodeFamily));

  const main = family.find((row) => row.session === session);
  const recordingsCount = family.filter((row) => row.recording).length;

  const current = main && {
    session,
    startedAt: main.startedAt,
    copies: recordingsCount - 1,
    subagents: family.length - recordingsCount,
  };

  return {
    title: main?.session,
    machine: undefined,
    facts: family,
    current,
    problem: !main
      ? "This session is no longer available."
      : family.some((row) => row.replacing)
        ? "A machine is replacing a transcript. Review this request when the upload finishes."
        : null,
    describe: (): ApprovalFindings | null =>
      !main || !current
        ? null
        : {
            _tag: "DeleteSession",
            ...current,
            title: main.title && showUnseen(main.title),
            events: family.reduce((sum, row) => sum + row.events, 0),
          },
  };
}, transaction);
