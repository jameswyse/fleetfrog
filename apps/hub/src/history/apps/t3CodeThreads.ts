import { DateTime, Duration, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { T3CodeTurn, T3ThreadAnswer, ThreadSession } from "@fleetfrog/protocol/domain/t3Code";
import { UserId } from "@fleetfrog/protocol/domain/user";

import { ChangeNotices } from "../../dashboard/changeNotices.ts";
import { sharesSessions } from "../../machines/machineFeatures.ts";
import { lockHistory } from "../lockHistory.ts";
import { givenTitle } from "../sessionTitle.ts";
import { threadKey } from "./sessionApps.ts";
import { t3Code } from "./t3Code.ts";

import type { MachineId } from "@fleetfrog/protocol/domain/machine";

const shortestRecheck = Duration.minutes(15);
const longestRecheck = Duration.days(30);
const firstRetry = Duration.hours(1);
const doublingRetries = 8;
const idleWait = 60;

const untitled = new Set(["New thread", "Untitled thread"]);
const linkPattern = /^https:\/\/app\.t3\.codes\/threads\/\w[\w%-]*\/\w[\w%-]*$/;
const threadIdPattern = "[A-Za-z0-9][A-Za-z0-9_.:-]*";
const longestThreadId = 200;

const decodeOwners = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ owner: Schema.NullOr(UserId) })),
);

const decodeDue = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ thread: Schema.String, sessions: Schema.Array(ThreadSession) })),
);

const isCollected = (sql: SqlClient.SqlClient) =>
  sql`${sharesSessions(sql, "m")} and not coalesce(h.source_tool,'codex')=any(m.uncollected_tools)`;

const saveAnswer = Effect.fnUntraced(
  function* (machine: MachineId, answer: T3ThreadAnswer) {
    const sql = yield* SqlClient.SqlClient;

    const [holder] = yield* sql`select owner from machines where id=${machine}`.pipe(
      Effect.flatMap(decodeOwners),
    );

    if (!holder?.owner) {
      return;
    }

    const { owner } = holder;

    yield* lockHistory(owner);

    const held = sql`t.owner=${owner} and t.thread=${threadKey(t3Code, answer.thread)}
      and exists(select 1 from history_sessions h join machines m on m.id=h.machine
        where h.owner=t.owner and h.session=t.session and m.id=${machine}
          and ${isCollected(sql)})`;

    const changed = yield* T3ThreadAnswer.match(answer, {
      Read: ({ title, link }) => {
        const shown = {
          title: untitled.has(title.trim()) ? null : givenTitle(title),
          link: link !== null && linkPattern.test(link) ? link : null,
        };

        return sql`update history_threads t set title=${shown.title},link=${shown.link}
          where ${held} and (t.title is distinct from ${shown.title}::text
            or t.link is distinct from ${shown.link}::text) returning 1`;
      },
      Missing: () =>
        sql`update history_threads t set link=null where ${held} and t.link is not null returning 1`,
      Failed: () => Effect.succeed([]),
    });

    yield* sql`update history_threads t set asked_at=${DateTime.toDateUtc(yield* DateTime.now)},
        failures=${answer._tag === "Failed" ? sql`t.failures+1` : sql`0`}
      where ${held}`;

    if (changed.length > 0) {
      yield* sql.afterCommit(ChangeNotices.use((notices) => notices.publish(owner, ["sessions"])));
    }
  },
  (saving) => SqlClient.SqlClient.use((sql) => sql.withTransaction(saving)),
);

const findDue = Effect.fnUntraced(function* (machine: MachineId) {
  const sql = yield* SqlClient.SqlClient;
  const now = DateTime.toDateUtc(yield* DateTime.now);

  const seconds = (duration: Duration.Duration) =>
    sql`make_interval(secs => ${Duration.toSeconds(duration)}::double precision)`;

  const [due] = yield* sql`select substr(thread,${t3Code.server.length + 2}::integer) as thread,
      (select jsonb_agg(distinct jsonb_build_object('tool',coalesce(h.source_tool,'codex'),
          'session',coalesce(h.source_session,h.session)))
        from machines m
        join history_threads t on t.owner=m.owner and t.current and t.thread=held.thread
        join history_sessions h on h.owner=t.owner and h.session=t.session and h.machine=m.id
        where m.id=${machine}) as sessions
    from (
      select t.thread,bool_or(t.asked_at is null) as unasked,max(t.asked_at) as asked_at,
        max(t.failures) as failures,
        coalesce(max(greatest(h.active_at,latest.active_at)),to_timestamp(0)) as active_at
      from machines m
      join history_threads t on t.owner=m.owner and t.current
      join history_sessions h on h.owner=t.owner and h.session=t.session and h.machine=m.id
      left join history_sessions latest on latest.owner=h.owner and latest.session=h.copy_of
      where m.id=${machine} and ${isCollected(sql)}
        and length(t.thread)<=${threadKey(t3Code, "").length + longestThreadId}::integer
        and t.thread ~ ${`^${threadKey(t3Code, threadIdPattern)}$`}
      group by t.thread
    ) held
    where unasked or ${now}::timestamptz>=asked_at+case when failures>0
      then ${seconds(firstRetry)}*power(2,least(failures-1,${doublingRetries}::integer))
      else least(greatest(${seconds(shortestRecheck)},asked_at-active_at),${seconds(longestRecheck)}) end
    order by active_at desc,thread limit 1`.pipe(Effect.flatMap(decodeDue));

  return due;
});

export const answerT3Code = Effect.fnUntraced(function* ({
  machine,
  version,
  answer,
}: {
  readonly machine: MachineId;
  readonly version: string | null;
  readonly answer: T3ThreadAnswer | undefined;
}) {
  if (answer !== undefined) {
    yield* saveAnswer(machine, answer);
  }

  const due = version === null ? undefined : yield* findDue(machine);

  return due === undefined
    ? T3CodeTurn.cases.Wait.make({ seconds: idleWait })
    : T3CodeTurn.cases.Read.make(due);
});
