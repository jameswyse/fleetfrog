import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { AwaitedSessions } from "@fleetfrog/protocol/agent/history";

import { lockCollectionOwner } from "./lockCollectionOwner.ts";
import { hubSessionId } from "./recordingId.ts";
import { isFinished } from "./sessionProgress.ts";

import type { MissingSessions } from "@fleetfrog/protocol/agent/history";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";

export const missingSessionSeconds = 60 * 60;

const mostAwaited = 256;

const decodeAwaited = Schema.decodeUnknownEffect(AwaitedSessions.fields.awaited);

export const closeMissingSessions = Effect.fnUntraced(function* (
  machine: MachineId,
  { tool, missing }: MissingSessions,
) {
  const sql = yield* SqlClient.SqlClient;
  const sessions = missing.map((recording) => hubSessionId(tool, recording));
  const awaited = sql`h.machine=${machine} and not h.purged and not ${isFinished(sql, "h")}`;

  const owner = yield* lockCollectionOwner(machine, tool, {
    scope: "session",
    rows: sql`h.session=any(${sessions}::uuid[]) and ${awaited}`,
  });

  if (owner === null) {
    return { awaited: [], closedFor: null };
  }

  const closed = yield* sql`update history_sessions h set ended_short=true
    where h.owner=${owner} and h.session=any(${sessions}::uuid[]) and ${awaited} returning 1`;

  if (closed.length > 0) {
    yield* Effect.logInfo(
      "Some sessions ended short because their files are no longer on the machine.",
    ).pipe(Effect.annotateLogs({ machine, tool, sessions: closed.length }));
  }

  const stillAwaited = yield* sql`select coalesce(h.source_session,h.session) as session,h.subagent
    from history_sessions h
    where h.owner=${owner} and ${awaited} and coalesce(h.source_tool,'codex')=${tool}
      and (h.source_tool is not null or h.subagent is null)
    order by h.session limit ${mostAwaited}`.pipe(Effect.flatMap(decodeAwaited));

  return { awaited: stillAwaited, closedFor: closed.length > 0 ? owner : null };
});
