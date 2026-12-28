import { Data, DateTime, Effect, Option, RcMap, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { CurrentCaller, Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { calendarDay } from "@fleetfrog/protocol/domain/calendarDay";
import { StoredInsights } from "@fleetfrog/protocol/domain/insights";
import { daysIn } from "@fleetfrog/protocol/domain/preferences";
import { StorageUnavailable } from "@fleetfrog/protocol/domain/storageUnavailable";

import { hubCommit, hubVersion } from "../../hubBuild.ts";
import { rpcStorage, type StorageError } from "../../persistence/storageFailure.ts";
import { setHistoryOwner, type HistoryReader } from "../visibleHistory.ts";

import type { InsightSection, InsightsRead } from "@fleetfrog/protocol/domain/insights";
import type { UsageRange } from "@fleetfrog/protocol/domain/preferences";
import type { UserId } from "@fleetfrog/protocol/domain/user";

type Request = InsightsRead & { readonly preset?: UsageRange };
type Part = keyof StoredInsights;
const version = hubCommit ?? hubVersion;
const denied = new Denied();

const eligible = Effect.fnUntraced(function* ({ preset, from, to, timeZone, ...filters }: Request) {
  if (!preset || Object.keys(filters).length > 0) {
    return null;
  }

  const today = calendarDay(yield* DateTime.now, DateTime.zoneMakeNamedUnsafe(timeZone));

  if (to !== today || from !== daysIn(preset, today).from) {
    return null;
  }

  const caller = yield* CurrentCaller;

  if ((yield* caller.history) !== "all") {
    return null;
  }

  return { owner: caller.owner, preset, from, to, timeZone };
});

const decodeRows = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      part: Schema.Literals(["overview", "turns", "tools", "skills", "filters"]),
      revision: Schema.String,
      report: Schema.String,
      version: Schema.String,
    }),
  ),
);

const decodeRevision = Schema.decodeUnknownEffect(
  Schema.NonEmptyArray(Schema.Struct({ revision: Schema.String })),
);

const decode = Schema.decodeUnknownOption(Schema.fromJsonString(StoredInsights));

const lockReports = Effect.fnUntraced(function* (owner: UserId) {
  const sql = yield* SqlClient.SqlClient;
  const users = yield* sql`select id from users where id=${owner} for key share`;

  if (!users.length) {
    return yield* denied;
  }

  return yield* sql`select lock_insights(${owner})`.pipe(Effect.asVoid);
});

export const readStoredInsights = Effect.fnUntraced(function* (
  input: Request,
  tab: InsightSection | undefined,
) {
  const key = yield* eligible(input);

  if (!key) {
    return {};
  }

  const sql = yield* SqlClient.SqlClient;
  const { owner, preset, to, timeZone } = key;

  const parts =
    tab === "skills"
      ? ["skills", "filters"]
      : tab
        ? [tab]
        : ["overview", "turns", "tools", "skills"];

  yield* lockReports(owner);

  const rows = yield* sql`
    select part,revision,report,version from insight_reports
    where owner=${owner} and zone=${timeZone} and preset=${preset} and day=${to}
      and part=any(${parts}::text[]) and report is not null`.pipe(Effect.flatMap(decodeRows));

  const reports: StoredInsights = {};

  for (const row of rows) {
    const result = row.version === version ? decode(row.report) : Option.none();

    if (Option.isSome(result) && result.value[row.part] !== undefined) {
      Object.assign(reports, { [row.part]: result.value[row.part] });
    } else {
      yield* sql`update insight_reports set report=null where revision=${row.revision} and report=${row.report}`;
    }
  }

  return reports;
});

class Refresh extends Data.Class<{
  owner: UserId;
  from: string;
  to: string;
  timeZone: string;
  part: Part;
  revision: string;
}> {}

export const makeInsightRefresh = Effect.fnUntraced(function* <A>(
  calculate: (
    reader: HistoryReader,
    input: InsightsRead,
    part: Part,
  ) => Effect.Effect<A, StorageError | Denied, SqlClient.SqlClient>,
) {
  const sql = yield* SqlClient.SqlClient;

  const refresh = Effect.fnUntraced(function* ({
    owner,
    from,
    to,
    timeZone,
    part,
    revision,
  }: Refresh) {
    const reader = { owner, projects: "all" } as const;

    const result = yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`set transaction isolation level repeatable read`;
        yield* setHistoryOwner(sql, reader);

        return yield* calculate(reader, { from, to, timeZone }, part);
      }),
    );

    const updated =
      yield* sql`update insight_reports set report=${JSON.stringify({ [part]: result })}
      where revision=${revision} returning 1`;

    return updated.length ? Option.some(result) : Option.none();
  });

  const running = yield* RcMap.make({ lookup: refresh });

  return Effect.fnUntraced(function* <E, R>(
    input: Request,
    part: Part,
    live: Effect.Effect<A, E, R>,
  ) {
    const key = yield* eligible(input);

    if (!key) {
      return yield* live;
    }

    const { owner, preset, to, timeZone } = key;

    const register = sql.withTransaction(
      Effect.andThen(
        lockReports(owner),
        sql`insert into insight_reports as r(owner,zone,preset,part,day,version)
          values (${owner},${timeZone},${preset},${part},${to},${version})
          on conflict(owner,zone,preset,part) do update set day=excluded.day,version=excluded.version,
            report=case when (r.day,r.version)=(excluded.day,excluded.version) then r.report end,
            revision=case when (r.day,r.version)=(excluded.day,excluded.version) then r.revision else excluded.revision end
          returning revision`,
      ).pipe(Effect.flatMap(decodeRevision)),
    );

    const caller = yield* CurrentCaller;

    for (let attempt = 0; attempt < 3; attempt++) {
      const [entry] = yield* register;

      const result = yield* RcMap.get(
        running,
        new Refresh({ ...key, part, revision: entry.revision }),
      ).pipe(Effect.scoped);

      if ((yield* caller.history) !== "all") {
        return yield* denied;
      }

      if (Option.isSome(result)) {
        return result.value;
      }
    }

    return yield* new StorageUnavailable();
  }, rpcStorage);
});
