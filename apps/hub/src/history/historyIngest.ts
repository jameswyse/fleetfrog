import { createHash } from "node:crypto";

import { Array, Context, Effect, Layer, Option, Schema, Semaphore } from "effect";
import { SqlClient } from "effect/sql";

import {
  ActivityPosition,
  eventVersion,
  HistoryActivity,
  HistoryActivityReply,
  HistoryBatch,
  HistoryKeys,
  HistoryPosition,
  HistoryPositions,
  HistoryReply,
} from "@fleetfrog/protocol/agent/history";
import { Count } from "@fleetfrog/protocol/domain/count";
import { Event, SessionId } from "@fleetfrog/protocol/domain/history";
import { repositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";

import { AuthSettingsStore } from "../auth/authSettingsStore.ts";
import { diagnostic, traceDatabase } from "../hubTracing.ts";
import { logStorageFailure } from "../persistence/storageFailure.ts";
import { saveActivity } from "./activity/saveActivity.ts";
import { closeMissingSessions } from "./closeMissingSessions.ts";
import { joinConversation } from "./conversationProject.ts";
import { separateCodexCopies } from "./copies/conversationCopies.ts";
import { lockCollectionOwner } from "./lockCollectionOwner.ts";
import { matchSession, matchSessions } from "./matchSessions.ts";
import { receiptKeys } from "./receiptSources.ts";
import { hubSessionId } from "./recordingId.ts";
import { TranscriptReplacer } from "./replacements/transcriptReplacer.ts";
import { saveTitles } from "./saveTitles.ts";
import { SearchIndexer } from "./searchIndexer.ts";
import { isoTime } from "./sessionHeader.ts";
import { promptText, summarise } from "./sessionSummary.ts";
import { usageFormats } from "./usageFormats.ts";

import type { MissingSessions, SessionTitles } from "@fleetfrog/protocol/agent/history";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";
import type { UserId } from "@fleetfrog/protocol/domain/user";

import type { StorageError } from "../persistence/storageFailure.ts";

const denied = HistoryReply.cases.Denied.make({});
const held = HistoryReply.cases.Held.make({});
const hold = Effect.fail(held);
const unavailable = HistoryReply.cases.Unavailable.make({});
const empty = { pieces: 0, chain: "" };
const position = (value: HistoryPosition) => HistoryReply.cases.Position.make({ position: value });

const unread = { reader: 0, events: 0, rows: 0, chain: "" };

const decodeStored = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      ...HistoryPosition.fields,
      session: SessionId,
      purged: Schema.Boolean,
      elsewhere: Schema.Boolean,
      activity: ActivityPosition,
      replacement: Schema.NullOr(HistoryPosition),
    }),
  ),
);

const decodeCollecting = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ replacing: Schema.Boolean, endedShort: Schema.Boolean })),
);

const transcripts = {
  progress: "history_sessions",
  events: "history_events",
  parts: "history_parts",
} as const;

const replacements = {
  progress: "history_replacements",
  events: "history_replacement_events",
  parts: "history_replacement_parts",
} as const;

const decodeProgress = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      ...HistoryPosition.fields,
      events: Count,
      target: Count,
      pending: Count,
      startedAt: Schema.NullOr(Schema.String),
      activeAt: Schema.NullOr(Schema.String),
      prompts: Count,
      reply: Schema.NullOr(Schema.String),
    }),
  ),
);

const decodeEvent = Schema.decodeUnknownEffect(Schema.fromJsonString(Event), {
  onExcessProperty: "error",
});

const maxEventBytes = 64 * 1024 * 1024;
const maxBatchBytes = 1024 * 1024;
const maxPieceBytes = 4096;

const reportBlocked = (machine: MachineId, tool: HistoryKeys["tool"], blocked: number) =>
  Effect.logInfo(
    "Some sessions only sync from the first machine to collect them. Changes on this machine won't sync while the first is still paired.",
  ).pipe(Effect.annotateLogs({ machine, tool, blocked }));

const readPositions = Effect.fnUntraced(function* (
  machine: MachineId,
  { tool, sessions }: HistoryKeys,
) {
  const sql = yield* SqlClient.SqlClient;
  const ids = sessions.map((recording) => hubSessionId(tool, recording));

  const abandoned = sql`${sql.in("h.session", ids)}
    and not exists(select 1 from machines m where m.id=h.machine)`;

  const owner = yield* lockCollectionOwner(machine, tool, { scope: "history", rows: abandoned });

  if (owner === null) {
    return HistoryPositions.cases.Denied.make({});
  }

  const claimed = yield* sql`update history_sessions h set machine=${machine}
    where h.owner=${owner} and not h.purged and ${abandoned} returning h.session`;

  if (claimed.length > 0) {
    yield* matchSessions(owner);
  }

  const stored = yield* sql`select h.session,h.pieces,h.chain,h.purged,
      h.machine is distinct from ${machine} as elsewhere,
      json_build_object('reader',h.activity_reader,'events',h.activity_events,
        'rows',h.activity_rows,'chain',h.activity_chain)
        as activity,
      case when r.session is not null
        then json_build_object('pieces',r.pieces,'chain',r.chain) end as replacement
    from history_sessions h left join history_replacements r using(owner,session)
    where h.owner=${owner} and ${sql.in("h.session", ids)}`.pipe(Effect.flatMap(decodeStored));

  const blocked = stored.filter((row) => row.elsewhere && !row.purged).length;

  if (blocked > 0) {
    yield* reportBlocked(machine, tool, blocked);
  }

  const bySession = new Map(stored.map((row) => [row.session, row]));

  const stands = ids.map((id) => {
    const row = bySession.get(id);

    if (row === undefined) {
      return { transcript: empty, activity: unread };
    }

    if (row.purged || row.elsewhere) {
      return { transcript: null, activity: null };
    }

    return row.replacement
      ? { transcript: row.replacement, activity: unread }
      : { transcript: { pieces: row.pieces, chain: row.chain }, activity: row.activity };
  });

  return HistoryPositions.cases.Positions.make({
    positions: stands.map(({ transcript }) => transcript),
    activity: stands.map(({ activity }) => activity),
    events: eventVersion,
  });
});

type Start = Extract<HistoryBatch, { _tag: "Start" }>;

const restart = Effect.fnUntraced(function* (
  machine: MachineId,
  owner: UserId,
  session: typeof SessionId.Type,
  { tool, session: native, subagent, target, origin }: Start,
) {
  const sql = yield* SqlClient.SqlClient;

  const parent = origin.parent && hubSessionId(tool, { session: origin.parent, subagent: null });

  const forkedFrom =
    origin.forkedFrom && hubSessionId(tool, { session: origin.forkedFrom, subagent: null });

  const sourceTool = tool === "codex" ? null : tool;
  const sourceSession = sourceTool === null ? null : native;

  const [erased] = yield* sql`select h.session from history_sessions h
    where h.owner=${owner} and h.purged
      and ${sql.in("h.session", [parent ?? session, forkedFrom ?? session])}
      and not exists(select 1 from history_sessions s where s.owner=h.owner and s.session=${session})
    limit 1`;

  if (erased) {
    yield* sql`select purge_codex_session(${owner},${session})`;

    return undefined;
  }

  const [refused] = yield* sql`select not h.purged and h.machine<>${machine} as elsewhere
    from history_sessions h
    where h.owner=${owner} and h.session=${session} and (
      h.purged or h.machine<>${machine}
      or h.source_tool is distinct from ${sourceTool}
      or h.source_session is distinct from ${sourceSession} or h.subagent is distinct from ${subagent}
      or ${target}<=(select max(e.ordinal) from history_events e
        where e.owner=h.owner and e.session=h.session)
    )`;

  if (refused) {
    if (refused.elsewhere === true) {
      yield* reportBlocked(machine, tool, 1);
    }

    return yield* hold;
  }

  if (tool === "claude-code") {
    yield* sql`insert into claude_collection(owner,machine) values (${owner},${machine})
      on conflict do nothing`;
  }

  const read = {
    target,
    parent,
    fork_of: forkedFrom !== session ? forkedFrom : null,
    folder: origin.folder,
    repository: origin.repository && repositoryKey(origin.repository),
  };

  yield* sql`delete from history_replacements where owner=${owner} and session=${session}`;

  const collected = yield* sql`select 1 from history_sessions
    where owner=${owner} and session=${session} and events>0`;

  if (collected.length > 0) {
    yield* sql`insert into history_replacements ${sql.insert({ owner, session, ...read })}`;

    return undefined;
  }

  const copiedFrom = tool === "claude-code" ? forkedFrom : null;

  const [source] = yield* sql`select project,assigned_project,previous_projects
    from history_sessions where owner=${owner} and session=${copiedFrom} and not purged`;

  yield* sql`insert into history_sessions ${sql.insert({
    owner,
    session,
    project: null,
    assigned_project: null,
    previous_projects: [],
    ...source,
    unplaced_fork_of: copiedFrom,
    claude_collector: tool === "claude-code" ? machine : null,
    fork_seen_at: forkedFrom ? "now" : null,
    source_tool: sourceTool,
    source_session: sourceSession,
    machine,
    subagent,
    ...read,
  })} on conflict(owner,session) do update set ${sql.update({
    ...read,
    pieces: 0,
    chain: "",
    pending: 0,
  })}`;

  yield* sql`delete from history_parts where owner=${owner} and session=${session}`;

  yield* matchSession(owner, session);
  yield* joinConversation(owner, session);

  return undefined;
});

const append = Effect.fnUntraced(function* (machine: MachineId, batch: HistoryBatch) {
  const sql = yield* SqlClient.SqlClient;
  const { tool } = batch;
  const { format } = usageFormats[tool];
  const session = hubSessionId(tool, batch);

  const owner = yield* lockCollectionOwner(machine, tool, {
    scope: batch._tag === "Start" ? "history" : "session",
    rows: sql`h.session=${session} and h.machine=${machine}`,
  });

  if (owner === null) {
    return denied;
  }

  if (batch._tag === "Start") {
    yield* restart(machine, owner, session, batch);
  }

  const [collecting] = yield* sql`select exists(
        select 1 from history_replacements r where r.owner=h.owner and r.session=h.session
      ) as replacing,h.ended_short as "endedShort"
    from history_sessions h
    where h.owner=${owner} and h.session=${session} and h.machine=${machine} and not h.purged
    for update`.pipe(Effect.flatMap(decodeCollecting));

  const tables = collecting?.replacing ? replacements : transcripts;

  const [row] = yield* sql`select pieces,chain,events,target,pending,prompts,reply,
      ${isoTime(sql, sql`started_at`)} as "startedAt",${isoTime(sql, sql`active_at`)} as "activeAt"
    from ${sql(tables.progress)} where owner=${owner} and session=${session}`.pipe(
    Effect.flatMap(decodeProgress),
  );

  if (!collecting) {
    return held;
  }

  if (!row) {
    return unavailable;
  }

  const start = batch._tag === "Start" ? empty : batch.position;

  const end = {
    pieces: start.pieces + batch.pieces.length,
    chain: batch.pieces.reduce(
      (hash, piece) => createHash("sha256").update(hash).update(piece).digest("hex"),
      start.chain,
    ),
  };

  if (row.pieces === end.pieces && row.chain === end.chain) {
    return position(end);
  }

  if (row.pieces !== start.pieces || row.chain !== start.chain) {
    return yield* hold;
  }

  const target = Math.max(row.target, batch.target);
  const events: Event[] = [];
  const parts: string[] = [];
  let pending = row.pending;

  for (const piece of batch.pieces) {
    pending += Buffer.byteLength(piece);

    if (pending > maxEventBytes) {
      return yield* hold;
    }

    if (!piece.endsWith("\n")) {
      parts.push(piece);
      continue;
    }

    let line = parts.splice(0).join("") + piece;

    if (events.length === 0 && row.pending > 0) {
      const [stored] = yield* sql`with taken as (
          delete from ${sql(tables.parts)} where owner=${owner} and session=${session} returning piece,data
        ) select coalesce(string_agg(data,'' order by piece),'') as prefix from taken`.pipe(
        Effect.flatMap(
          Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ prefix: Schema.String }))),
        ),
      );

      if (!stored || Buffer.byteLength(stored.prefix) !== row.pending) {
        return yield* hold;
      }

      line = stored.prefix + line;
    }

    pending = 0;

    const event = yield* decodeEvent(line).pipe(
      Effect.tapError(() =>
        Effect.logWarning(
          "A session can't be collected because the hub doesn't recognise one of its events. Check that the agent and the hub run the same version.",
        ).pipe(Effect.annotateLogs({ machine, tool, session, event: row.events + events.length })),
      ),
      Effect.mapError(() => held),
    );

    if (
      event.kind === "usage" &&
      ((event.claude !== undefined) !== (format === "claude") ||
        (event.response !== undefined) !== (format === "response") ||
        (format !== "cumulative" && (event.total !== null || event.last !== null)))
    ) {
      return yield* hold;
    }

    if ((row.events + events.length === 0) !== (event.kind === "session")) {
      return yield* hold;
    }

    events.push(event);
  }

  const received = row.events + events.length;

  if (received > target || (received === target && pending > 0)) {
    return yield* hold;
  }

  if (Array.isArrayNonEmpty(events)) {
    const rows = Array.map(events, (event, index) => {
      const { body, ...details } = "body" in event ? event : { ...event, body: null };

      return {
        owner,
        session,
        ordinal: row.events + index,
        kind: event.kind,
        body,
        record_receipts: receiptKeys(event),
        prompt: promptText(event) !== "",
        details: JSON.stringify(details),
      };
    });

    yield* sql`insert into ${sql(tables.events)} as e ${sql.insert(rows)}
      on conflict(owner,session,ordinal) do update
      set kind=excluded.kind,body=excluded.body,prompt=excluded.prompt,details=excluded.details,
          record_receipts=excluded.record_receipts
      where (e.kind,e.body,e.prompt,e.details,e.record_receipts) is distinct from
        (excluded.kind,excluded.body,excluded.prompt,excluded.details,excluded.record_receipts)`;
  }

  if (Array.isArrayNonEmpty(parts)) {
    const first = end.pieces - parts.length + 1;

    yield* sql`insert into ${sql(tables.parts)} ${sql.insert(
      Array.map(parts, (data, index) => ({ owner, session, piece: first + index, data })),
    )}`;
  }

  const resumes = collecting.endedShort || (row.events === row.target && target > row.target);

  if (tables === transcripts && tool === "codex" && row.events > 0 && resumes) {
    yield* separateCodexCopies(owner, [session]);
  }

  if (tables === transcripts && collecting.endedShort) {
    yield* sql`update history_sessions set copy_of=null,unshared='{}',compared_events=0
      where owner=${owner} and session=${session} and copy_of is not null`;
  }

  const summary = summarise(row, events);

  yield* sql`update ${sql(tables.progress)} set ${sql.update({
    ...end,
    target,
    pending,
    events: received,
    started_at: summary.startedAt,
    active_at: summary.activeAt,
    prompts: summary.prompts,
    reply: summary.reply,
    ...(tables === replacements ? { updated_at: "now" } : { ended_short: false }),
  })} where owner=${owner} and session=${session}`;

  return position(end);
});

function fits(request: HistoryBatch | HistoryActivity) {
  return Buffer.byteLength(JSON.stringify(request)) <= maxBatchBytes;
}

function acceptable(batch: HistoryBatch) {
  return (
    fits(batch) &&
    batch.pieces.every(
      (piece) =>
        piece.isWellFormed() &&
        !piece.includes("\0") &&
        Buffer.byteLength(piece) <= maxPieceBytes &&
        !piece.slice(0, -1).includes("\n"),
    )
  );
}

function textBytes({ pieces }: HistoryBatch) {
  return pieces.reduce((bytes, piece) => bytes + Buffer.byteLength(piece), 0);
}

function recordOutcome(reply: HistoryReply | HistoryPositions | HistoryActivityReply) {
  return reply._tag === "Position" || reply._tag === "Positions"
    ? Effect.void
    : Effect.annotateCurrentSpan("fleetfrog.outcome", reply._tag);
}

export class HistoryIngest extends Context.Service<
  HistoryIngest,
  {
    readonly positions: (machine: MachineId, payload: unknown) => Effect.Effect<HistoryPositions>;
    readonly append: (machine: MachineId, payload: unknown) => Effect.Effect<HistoryReply>;
    readonly saveActivity: (
      machine: MachineId,
      payload: unknown,
    ) => Effect.Effect<HistoryActivityReply>;
    readonly saveTitles: (
      machine: MachineId,
      titles: SessionTitles,
    ) => Effect.Effect<void, StorageError>;
    readonly closeMissing: (
      machine: MachineId,
      missing: MissingSessions,
    ) => Effect.Effect<Effect.Success<ReturnType<typeof closeMissingSessions>>, StorageError>;
  }
>()("fleetfrog/HistoryIngest") {
  static readonly layer = Layer.effect(
    HistoryIngest,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const auth = yield* AuthSettingsStore;
      const indexer = yield* SearchIndexer;
      const replacer = yield* TranscriptReplacer;
      const permits = yield* Semaphore.make(2);

      const transact = <A, E>(
        change: Effect.Effect<A, E, SqlClient.SqlClient | AuthSettingsStore>,
      ) =>
        change.pipe(
          sql.withTransaction,
          Effect.provideService(SqlClient.SqlClient, sql),
          Effect.provideService(AuthSettingsStore, auth),
          traceDatabase,
          Effect.withSpan("History.transaction", diagnostic("history")),
          permits.withPermits(1),
        );

      return HistoryIngest.of({
        positions: Effect.fn("History.positions", diagnostic("history"))(
          function* (machine, payload) {
            const keys = yield* Schema.decodeUnknownEffect(HistoryKeys, {
              onExcessProperty: "error",
            })(payload).pipe(Effect.mapError(() => denied));

            return yield* transact(readPositions(machine, keys));
          },
          Effect.catchTag("Denied", () => Effect.succeed(HistoryPositions.cases.Denied.make({}))),
          Effect.catchTag(["SqlError", "SchemaError"], (error) =>
            logStorageFailure(error).pipe(Effect.as(HistoryPositions.cases.Unavailable.make({}))),
          ),
          Effect.tap(recordOutcome),
        ),
        append: Effect.fn("History.append", diagnostic("history"))(
          function* (machine, payload) {
            const batch = yield* Schema.decodeUnknownEffect(HistoryBatch, {
              onExcessProperty: "error",
            })(payload).pipe(Effect.mapError(() => held));

            if (!acceptable(batch)) {
              return held;
            }

            return yield* transact(append(machine, batch)).pipe(
              Effect.tap(() => replacer.finish(machine, hubSessionId(batch.tool, batch))),
              Effect.tap(() => indexer.textAdded(textBytes(batch))),
            );
          },
          Effect.catchTag("Held", () => Effect.succeed(held)),
          Effect.catchTag(["SqlError", "SchemaError"], (error) =>
            logStorageFailure(error).pipe(Effect.as(unavailable)),
          ),
          Effect.tap(recordOutcome),
        ),
        saveActivity: Effect.fn("History.saveActivity", diagnostic("history"))(
          function* (machine, payload) {
            const activity = yield* Schema.decodeUnknownEffect(HistoryActivity, {
              onExcessProperty: "error",
            })(payload).pipe(
              Effect.tapError(() =>
                Effect.logWarning(
                  "The hub doesn't recognise how an agent described a session's work. Check that the agent and the hub run the same version.",
                ).pipe(Effect.annotateLogs({ machine })),
              ),
              Effect.option,
            );

            return Option.isSome(activity) && fits(activity.value)
              ? yield* transact(saveActivity(machine, activity.value))
              : HistoryActivityReply.cases.Held.make({});
          },
          Effect.catchTag(["SqlError", "SchemaError"], (error) =>
            logStorageFailure(error).pipe(
              Effect.as(HistoryActivityReply.cases.Unavailable.make({})),
            ),
          ),
          Effect.tap(recordOutcome),
        ),
        saveTitles: Effect.fn(
          "History.saveTitles",
          diagnostic("history"),
        )((machine, titles) => transact(saveTitles(machine, titles))),
        closeMissing: Effect.fn(
          "History.closeMissing",
          diagnostic("history"),
        )((machine, missing) => transact(closeMissingSessions(machine, missing))),
      });
    }),
  ).pipe(Layer.provide([SearchIndexer.layer, TranscriptReplacer.layer]));
}
