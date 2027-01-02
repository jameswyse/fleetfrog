import { Data, DateTime, Effect, Iterable, Option, RcMap, Schedule, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { CurrentCaller, Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { calendarDay } from "@fleetfrog/protocol/domain/calendarDay";
import { StoredInsights } from "@fleetfrog/protocol/domain/insights";
import { daysIn, UsageRange } from "@fleetfrog/protocol/domain/preferences";
import { StorageUnavailable } from "@fleetfrog/protocol/domain/storageUnavailable";
import { TimeZoneName } from "@fleetfrog/protocol/domain/usage";
import { UserId } from "@fleetfrog/protocol/domain/user";

import { describeDefect, outliveFailures } from "../../persistence/repeatInBackground.ts";
import {
  logStorageFailure,
  rpcStorage,
  type StorageError,
} from "../../persistence/storageFailure.ts";
import { setHistoryOwner, type HistoryReader } from "../visibleHistory.ts";

import type { InsightSection, InsightsRead } from "@fleetfrog/protocol/domain/insights";

type Request = InsightsRead & { readonly preset?: UsageRange };
const Part = Schema.Literals(["overview", "turns", "tools", "skills", "filters"]);
type Part = typeof Part.Type;

const reportVersions: Record<Part, string> = {
  overview: "overview:2",
  turns: "turns:3",
  tools: "tools:2",
  skills: "skills:3",
  filters: "filters:3",
};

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
      part: Part,
      revision: Schema.String,
      report: Schema.String,
      version: Schema.String,
    }),
  ),
);

const Revision = Schema.Struct({ revision: Schema.String });
const decodeRevision = Schema.decodeUnknownEffect(Schema.NonEmptyArray(Revision));
const decodePrepared = Schema.decodeUnknownEffect(Schema.Array(Revision));

const decode = Schema.decodeUnknownOption(Schema.fromJsonString(StoredInsights), {
  onExcessProperty: "error",
});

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
    const result = row.version === reportVersions[row.part] ? decode(row.report) : Option.none();

    if (Option.isSome(result) && result.value[row.part] !== undefined) {
      Object.assign(reports, { [row.part]: result.value[row.part] });
    } else {
      yield* sql`update insight_reports set report=null where revision=${row.revision} and report=${row.report}`;
    }
  }

  return reports;
});

class Refresh extends Data.Class<{
  preset: UsageRange;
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

  const run = (request: Refresh) => RcMap.get(running, request).pipe(Effect.scoped);

  const read = Effect.fnUntraced(function* <E, R>(
    input: Request,
    part: Part,
    live: Effect.Effect<A, E, R>,
  ) {
    const key = yield* eligible(input);

    if (!key) {
      return yield* live;
    }

    const { owner, preset, to, timeZone } = key;
    const version = reportVersions[part];

    const register = sql.withTransaction(
      Effect.andThen(
        lockReports(owner),
        sql`insert into insight_reports as r(owner,zone,preset,part,day,version)
          values (${owner},${timeZone},${preset},${part},${to},${version})
          on conflict(owner,zone,preset,part) do update set day=excluded.day,version=excluded.version,
            last_opened=excluded.last_opened,
            report=case when (r.day,r.version)=(excluded.day,excluded.version) then r.report end,
            revision=case when (r.day,r.version)=(excluded.day,excluded.version) then r.revision else excluded.revision end
          returning revision`,
      ).pipe(Effect.flatMap(decodeRevision)),
    );

    const caller = yield* CurrentCaller;

    for (let attempt = 0; attempt < 3; attempt++) {
      const [entry] = yield* register;

      const result = yield* run(new Refresh({ ...key, part, revision: entry.revision }));

      if ((yield* caller.history) !== "all") {
        return yield* denied;
      }

      if (Option.isSome(result)) {
        return result.value;
      }
    }

    return yield* new StorageUnavailable();
  }, rpcStorage);

  return {
    read,
    idle: RcMap.keys(running).pipe(Effect.map(Iterable.isEmpty)),
    prepare: (request: Refresh) => run(request).pipe(Effect.asVoid),
  };
});

const decodeRecent = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      owner: UserId,
      timeZone: TimeZoneName,
      day: Schema.String,
      version: Schema.NullOr(Schema.String),
      missing: Schema.Boolean,
      preset: UsageRange,
      part: Part,
      revision: Schema.String,
    }),
  ),
);

interface Preparer {
  readonly idle: Effect.Effect<boolean>;
  readonly prepare: (
    request: Refresh,
  ) => Effect.Effect<void, StorageError | Denied, SqlClient.SqlClient>;
}

type Preparation = "startup" | "rollover" | "retry";

export const prepareInsights = Effect.fnUntraced(function* (
  reports: Record<Part, Preparer>,
  mode: Preparation = "retry",
) {
  const sql = yield* SqlClient.SqlClient;

  const recent = yield* sql`select owner, zone as "timeZone", preset, part, revision, day::text,
      version, report is null as missing
    from insight_reports
    where last_opened > now() - interval '7 days'
    order by last_opened desc`.pipe(Effect.flatMap(decodeRecent));

  const idle = Effect.forEach(new Set(Object.values(reports)), (report) => report.idle);

  for (const { day, version: storedVersion, missing, ...row } of recent) {
    const to = calendarDay(yield* DateTime.now, DateTime.zoneMakeNamedUnsafe(row.timeZone));
    const version = reportVersions[row.part];

    const due =
      (storedVersion !== null && storedVersion !== version) || (mode !== "rollover" && missing);

    if (mode !== "startup" && !due && day === to) {
      continue;
    }

    yield* idle.pipe(
      Effect.repeat({
        until: (states) => states.every(Boolean),
        schedule: Schedule.spaced("1 second"),
      }),
    );

    const prepare = Effect.gen(function* () {
      const [entry] = yield* sql.withTransaction(
        Effect.andThen(
          lockReports(row.owner),
          sql`update insight_reports r set day=${to}, version=${version},
            report=case when (day,version)=(${to}::date,${version}) then report end,
            revision=case when (day,version)=(${to}::date,${version}) then revision else gen_random_uuid() end
            from users u where r.owner=u.id and u.role in ('admin','user')
              and r.owner=${row.owner} and r.revision=${row.revision}
            returning revision`,
        ).pipe(Effect.flatMap(decodePrepared)),
      );

      if (entry) {
        yield* reports[row.part].prepare(
          new Refresh({
            ...row,
            ...daysIn(row.preset, to),
            revision: entry.revision,
          }),
        );
      }
    });

    yield* prepare.pipe(
      Effect.catchTag("Denied", () => Effect.void),
      Effect.catch(logStorageFailure),
      Effect.catchDefect((defect) =>
        Effect.logError("Preparing an Insights report failed unexpectedly.").pipe(
          Effect.annotateLogs(describeDefect(defect)),
        ),
      ),
    );
    yield* Effect.sleep("100 millis");
  }
});

export const keepPreparingInsights = Effect.fnUntraced(function* (reports: Record<Part, Preparer>) {
  const prepare = (mode: Preparation) =>
    outliveFailures(prepareInsights(reports, mode), "Preparing Insights");

  yield* Effect.gen(function* () {
    yield* Effect.sleep("10 seconds");
    yield* prepare("startup");

    for (let minute = 1; ; minute++) {
      yield* Effect.sleep("1 minute");
      yield* prepare(minute % 15 === 0 ? "retry" : "rollover");
    }
  }).pipe(Effect.forkScoped);
});
