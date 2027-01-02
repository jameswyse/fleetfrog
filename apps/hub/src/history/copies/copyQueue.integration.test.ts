import { randomUUID } from "node:crypto";

import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { TestDatabase } from "../../persistence/testDatabase.ts";
import { readWaiting, skipWithoutCopies } from "./copyFinder.ts";

const minute = (number: number) => new Date(Date.UTC(2026, 0, 1, 0, number)).toISOString();

interface Recording {
  readonly name: string;
  readonly events?: number;
  readonly target?: number;
  readonly compared?: number;
  readonly purged?: boolean;
  readonly tool?: "claude-code" | null;
  readonly machine?: string;
  readonly started?: number;
  readonly inactive?: boolean;
  readonly parent?: string;
  readonly forkOf?: string;
  readonly copyOf?: string;
}

const recordings: ReadonlyArray<Recording> = [
  { name: "unfinished", events: 5, target: 9 },
  { name: "purged", purged: true, tool: null },
  { name: "child", parent: "claudeAlone" },
  { name: "claudeAlone" },
  { name: "codexAlone", tool: null },
  { name: "partlyCompared", compared: 2 },
  { name: "compared", compared: 4 },
  { name: "empty", events: 0, target: 0 },
  { name: "claudeForked" },
  { name: "claudeFork", forkOf: "claudeForked" },
  { name: "codexForked", tool: null },
  { name: "codexFork", tool: null, forkOf: "codexForked" },
  { name: "twinA", started: 1000 },
  { name: "twinB", started: 1000 },
  { name: "apartA", started: 1001 },
  { name: "apartB", started: 1001, machine: "reeds" },
  { name: "lateA", started: 1002 },
  { name: "lateB", started: 1002, events: 2 },
  { name: "front", inactive: true },
  { name: "copy", copyOf: "front" },
  { name: "unfinishedFront", events: 1 },
  { name: "heldCopy", copyOf: "unfinishedFront" },
];

const crowd: ReadonlyArray<Recording> = Array.from({ length: 150 }, (_, member) => ({
  name: `crowd${member}`,
}));

const decodeSessions = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ session: Schema.String })),
);

const decodeCompared = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ session: Schema.String, compared: Schema.Int })),
);

const decodeRead = Schema.decodeUnknownEffect(Schema.Tuple([Schema.Struct({ read: Schema.Int })]));

const record = Effect.fnUntraced(function* (email: string, crowded = false) {
  const sql = yield* SqlClient.SqlClient;
  const owner = UserId.make(randomUUID());
  const recorded = [...recordings, ...(crowded ? crowd : [])];
  const ids = new Map(recorded.map(({ name }) => [name, randomUUID() as string]));
  const named = new Map([...ids].map(([name, id]) => [id, name]));

  const rows = recorded.map((recording, position) => {
    return {
      session: ids.get(recording.name),
      events: recording.events ?? 4,
      target: recording.target ?? 4,
      compared_events: recording.compared ?? 0,
      purged: recording.purged ?? false,
      source_tool: recording.tool === undefined ? "claude-code" : recording.tool,
      machine: recording.machine ?? "pond",
      started_at: minute(recording.started ?? position),
      active_at: recording.inactive ? null : minute(position),
      parent: recording.parent === undefined ? null : ids.get(recording.parent),
      fork_of: recording.forkOf === undefined ? null : ids.get(recording.forkOf),
      copy_of: recording.copyOf === undefined ? null : ids.get(recording.copyOf),
    };
  });

  yield* sql`insert into users(id,email,display_name,role,created_at)
    values (${owner},${email},'Owner','admin','2026-01-01T00:00:00Z')`;
  yield* sql`insert into history_sessions(owner,session,events,target,compared_events,purged,
      source_tool,source_session,machine,started_at,active_at,parent,fork_of,copy_of)
    select ${owner},session,events,target,compared_events,purged,source_tool,
      case when source_tool is not null then session end,machine,
      started_at,active_at,parent,fork_of,copy_of
    from jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) as r(session uuid,events integer,
      target integer,compared_events integer,purged boolean,source_tool text,machine text,
      started_at timestamptz,active_at timestamptz,parent uuid,fork_of uuid,copy_of uuid)`;

  const inOrder = (sessions: ReadonlyArray<{ readonly session: string }>) =>
    sessions.map(({ session }) => named.get(session) ?? session);

  const compared = sql`select session,compared_events as compared from history_sessions
    where owner=${owner}`.pipe(
    Effect.flatMap(decodeCompared),
    Effect.map((sessions) =>
      Object.fromEntries(
        sessions.map((row) => [named.get(row.session) ?? row.session, row.compared]),
      ),
    ),
  );

  return { owner, inOrder, compared };
});

const waitingAmongEverySession = Effect.fnUntraced(function* (owner: UserId) {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql`select h.session from history_sessions h
    where h.owner=${owner} and h.compared_events<h.events
      and not h.purged and h.parent is null and h.events=h.target
      and not exists(select 1 from history_sessions l
        where l.owner=h.owner and l.session=h.copy_of and l.events<l.target)
    order by h.active_at desc nulls last,h.session`.pipe(Effect.flatMap(decodeSessions));
});

const skipAmongEverySession = Effect.fnUntraced(function* (owner: UserId) {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`update history_sessions h set compared_events=events
    where h.owner=${owner} and h.compared_events<h.events and (
      h.parent is not null
      or h.events=h.target and h.copy_of is null
        and not exists(select 1 from history_sessions o
          where o.owner=h.owner and o.started_at=h.started_at and o.session<>h.session
            and o.source_tool is not distinct from h.source_tool and o.machine=h.machine
            and not o.purged and o.parent is null and o.events=o.target)
        and (h.source_tool is not null or (h.fork_of is null and not exists(
          select 1 from history_sessions f where f.owner=h.owner and f.fork_of=h.session)))
        and not exists(select 1 from history_sessions c where c.owner=h.owner and c.copy_of=h.session)
    )`;
});

const changed = (
  before: Readonly<Record<string, number>>,
  after: Readonly<Record<string, number>>,
) =>
  Object.entries(after)
    .filter(([name, compared]) => before[name] !== compared)
    .map(([name]) => name);

const waitingAtFirst = [
  "apartA",
  "apartB",
  "claudeAlone",
  "claudeFork",
  "claudeForked",
  "codexAlone",
  "codexFork",
  "codexForked",
  "copy",
  "front",
  "lateA",
  "partlyCompared",
  "twinA",
  "twinB",
];

const withoutCopies = [
  "apartA",
  "apartB",
  "child",
  "claudeAlone",
  "claudeFork",
  "claudeForked",
  "codexAlone",
  "lateA",
  "partlyCompared",
  "purged",
];

const waitingAfterwards = ["codexFork", "codexForked", "copy", "front", "twinA", "twinB"];

for (const crowded of [false, true]) {
  const others = crowded ? crowd.map(({ name }) => name) : [];

  test(
    `${crowded ? "a queue too long to read by key" : "a short queue"} finds and skips the same sessions as reading every session`,
    liveEffect(() =>
      Effect.gen(function* () {
        const queued = yield* record("queued@example.test", crowded);
        const every = yield* record("every@example.test", crowded);

        const waiting = queued.inOrder(yield* readWaiting(queued.owner));

        assert.deepEqual(waiting, every.inOrder(yield* waitingAmongEverySession(every.owner)));
        assert.deepEqual(waiting.toSorted(), [...waitingAtFirst, ...others].toSorted());

        const before = yield* queued.compared;
        yield* skipWithoutCopies(queued.owner);
        yield* skipAmongEverySession(every.owner);
        const after = yield* queued.compared;

        assert.deepEqual(after, yield* every.compared);
        assert.deepEqual(
          changed(before, after).toSorted(),
          [...withoutCopies, ...others].toSorted(),
        );

        const left = queued.inOrder(yield* readWaiting(queued.owner));

        assert.deepEqual(left, every.inOrder(yield* waitingAmongEverySession(every.owner)));
        assert.deepEqual(left.toSorted(), waitingAfterwards);
      }).pipe(Effect.provide(TestDatabase)),
    ),
  );
}

test(
  "a pass over the queue visits the waiting sessions without reading the whole history",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const { owner, inOrder } = yield* record("owner@example.test");

      yield* sql`insert into history_sessions(owner,session,events,target,compared_events,folder,title)
        select ${owner},gen_random_uuid(),size,size,size,filling,filling
        from generate_series(1,21000) filler
        cross join lateral (select (random()*2000)::integer as size where filler>0) sized
        cross join lateral (
          select string_agg(md5(random()::text),'') as filling from generate_series(1,28)
          where filler>0
        ) filled`;
      yield* sql`analyze history_sessions`;

      const sessionsRead = sql`select (seq_tup_read+idx_tup_fetch)::integer as read
        from pg_stat_xact_user_tables where relid='history_sessions'::regclass`.pipe(
        Effect.flatMap(decodeRead),
        Effect.map(([{ read }]) => read),
      );

      yield* sql.withTransaction(
        Effect.gen(function* () {
          const start = yield* sessionsRead;
          yield* skipWithoutCopies(owner);
          const skipped = yield* sessionsRead;
          const waiting = inOrder(yield* readWaiting(owner));
          const end = yield* sessionsRead;

          assert.equal(waiting.length, 6);
          assert(
            skipped - start < 500,
            `${skipped - start} session rows read to skip ten sessions`,
          );
          assert(end - skipped < 500, `${end - skipped} session rows read to find six sessions`);
        }),
      );
    }).pipe(Effect.provide(TestDatabase)),
  ),
);
