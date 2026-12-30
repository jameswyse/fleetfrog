import { createHash } from "node:crypto";

import {
  Array as Arr,
  Cache,
  Context,
  DateTime,
  Duration,
  Effect,
  Exit,
  Layer,
  Option,
  Result,
  Schema,
  Semaphore,
  Stream,
  SubscriptionRef,
} from "effect";
import { HttpClientResponse } from "effect/http";
import { SqlClient } from "effect/sql";

import { addDays, CalendarDay } from "@fleetfrog/protocol/domain/calendarDay";

import { unavailable } from "../connections/connectionFailure.ts";
import { retryDelay } from "../connections/followConnection.ts";
import { demoActionsUsage } from "../demo/demoActionsUsage.ts";
import { HubConfig } from "../hubConfig.ts";
import { traceJob } from "../hubTracing.ts";
import { JsonColumn } from "../persistence/database.ts";
import { logStorageFailure, type StorageError } from "../persistence/storageFailure.ts";
import { actionsReport, BilledRunner, type BillingDay } from "./actionsReport.ts";
import { isNearLimit } from "./githubApi.ts";
import { readBilling } from "./githubBilling.ts";
import { GithubStore, type GithubConnection } from "./githubStore.ts";

import type { ActionsPeriod, ActionsResult } from "@fleetfrog/protocol/domain/actionsUsage";

const report = Schema.Struct({
  usageItems: Schema.Array(
    Schema.Struct({
      date: Schema.DateTimeUtcFromString,
      product: Schema.String,
      unitType: Schema.String,
      sku: Schema.String,
      quantity: Schema.Finite,
      grossAmount: Schema.Finite,
      discountAmount: Schema.Finite,
      netAmount: Schema.Finite,
      repositoryName: Schema.optionalKey(Schema.NullOr(Schema.String)),
    }),
  ),
});

const readMonth = Effect.fn("ActionsUsage.readMonth")(
  function* (connection: GithubConnection, day: string) {
    const response = yield* readBilling(connection, DateTime.makeUnsafe(day));

    if (response === undefined || response === "Denied") {
      return null;
    }

    const { usageItems } = yield* HttpClientResponse.schemaBodyJson(report)(response).pipe(
      Effect.mapError(() => unavailable("GitHub returned an unreadable billing report.")),
    );

    const days = new Map<string, BilledRunner[]>();

    for (const item of usageItems) {
      if (item.product.toLowerCase() !== "actions" || item.unitType.toLowerCase() !== "minutes") {
        continue;
      }

      const date = DateTime.formatIsoDateUtc(item.date);
      const { repositoryName, sku, quantity, grossAmount, discountAmount, netAmount } = item;

      const repository = repositoryName?.includes("/")
        ? repositoryName
        : `${connection.owner}/${repositoryName || "(unknown)"}`;

      const runners = days.get(date) ?? [];
      runners.push({ repository, sku, minutes: quantity, grossAmount, discountAmount, netAmount });
      days.set(date, runners);
    }

    return { days, low: isNearLimit(response) };
  },
  Effect.timeoutOrElse({
    duration: "10 seconds",
    orElse: () => Effect.fail(unavailable("GitHub took too long to answer.")),
  }),
  Effect.result,
);

const stored = JsonColumn(Schema.Array(BilledRunner));
const encode = Schema.encodeSync(stored);

const decode = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      day: CalendarDay,
      fetched_at: Schema.DateTimeUtcFromDate,
      runners_json: stored,
    }),
  ),
);

const connectionKey = ({ owner, login, token }: GithubConnection) =>
  createHash("sha256")
    .update(JSON.stringify([owner, login, token]))
    .digest("hex");

const makeActionsUsage = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const github = yield* GithubStore;
  const { demo } = yield* HubConfig;
  const serial = yield* Semaphore.make(1);

  const paused = yield* Cache.makeWith<
    string,
    { status: "Denied" | "Refused" | "Retry"; wait: Duration.Duration }
  >(() => Effect.never, {
    capacity: 500,
    timeToLive: (exit) => (Exit.isSuccess(exit) ? exit.value.wait : Duration.zero),
  });

  yield* SubscriptionRef.changes(github.connection).pipe(
    Stream.runForEach((settings) => {
      const keys = settings?.connections.map(connectionKey) ?? [];

      const purge =
        keys.length === 0
          ? sql`delete from github_actions_usage`
          : sql`delete from github_actions_usage where not (${sql.in("connection", keys)})`;

      return purge.pipe(
        serial.withPermits(1),
        traceJob("ActionsUsage.purge"),
        Effect.catch(logStorageFailure),
      );
    }),
    Effect.forkScoped,
  );

  const read = Effect.fn("ActionsUsage.read")(function* (
    period: ActionsPeriod | undefined,
  ): Effect.fn.Return<typeof ActionsResult.Type, StorageError> {
    const now = yield* DateTime.now;
    const today = DateTime.formatIsoDateUtc(now);
    const earliest = DateTime.formatIsoDateUtc(DateTime.subtract(now, { months: 24 }));
    const from = period && period.from > earliest ? period.from : earliest;
    const to = period && period.to < today ? period.to : today;
    const days = [];

    if (period) {
      for (let day = to; day >= from; day = addDays(day, -1)) {
        days.push(day);
      }
    }

    if (demo) {
      return period ? demoActionsUsage(period, days, today) : "Available";
    }

    const firstMonth = (period ? from : today).slice(0, 7);
    const lastMonth = to.slice(0, 7);
    const thisMonth = today.slice(0, 7);
    const refreshAfter = DateTime.subtract(now, { hours: 1 });
    const settings = yield* SubscriptionRef.get(github.connection);
    const results: Array<BillingDay> = [];
    let partial = period !== undefined && period.from < earliest;
    let available = false;
    let refreshFailed = false;

    for (const connection of settings?.connections ?? []) {
      const key = connectionKey(connection);

      const blocked = yield* Cache.getOption(paused, key);

      if (Option.isSome(blocked) && blocked.value.status !== "Retry") {
        partial ||= blocked.value.status === "Refused";
        continue;
      }

      const rows = yield* sql`select day, fetched_at, runners_json from github_actions_usage
        where connection = ${key} and (
          day = (select max(day) from github_actions_usage where connection = ${key})
          or left(day, 7) = ${thisMonth}
          or left(day, 7) between ${firstMonth} and ${lastMonth}
        )`.pipe(Effect.flatMap(decode));

      const saved = new Map(rows.map((row) => [row.day, row]));

      const isFresh = (day: string) => {
        const row = saved.get(day);

        return (
          row !== undefined &&
          (DateTime.formatIsoDateUtc(row.fetched_at) >= addDays(day, 3) ||
            DateTime.isGreaterThan(row.fetched_at, refreshAfter))
        );
      };

      const ownerDays: Array<BillingDay> = [];
      let allowed = saved.size > 0;
      let stopped = Option.isSome(blocked);

      for (const day of new Set([today, ...days])) {
        if (!isFresh(day) && !stopped) {
          if ((yield* DateTime.now).epochMilliseconds - now.epochMilliseconds >= 4500) {
            return "Loading";
          }

          if ((yield* SubscriptionRef.get(github.connection)) !== settings) {
            return null;
          }

          const result = yield* readMonth(connection, day);

          if (Result.isFailure(result)) {
            yield* Cache.set(paused, key, {
              status: "Retry" as const,
              wait: retryDelay(result.failure),
            });
            stopped = true;
          } else if (result.success === null) {
            partial ||= allowed;
            yield* sql`delete from github_actions_usage where connection = ${key}`;
            yield* Cache.set(paused, key, {
              status: allowed ? ("Refused" as const) : ("Denied" as const),
              wait: Duration.minutes(5),
            });
            allowed = false;
            break;
          } else {
            const month = day.slice(0, 7);
            const updates = [];

            for (
              let date = month + "-01";
              date <= today && date.startsWith(month);
              date = addDays(date, 1)
            ) {
              if (isFresh(date)) {
                continue;
              }

              const runners = result.success.days.get(date) ?? [];
              saved.set(date, { day: date, fetched_at: now, runners_json: runners });
              updates.push({
                connection: key,
                day: date,
                fetched_at: DateTime.toDate(now),
                runners_json: encode(runners),
              });
            }

            if (Arr.isArrayNonEmpty(updates)) {
              yield* sql`insert into github_actions_usage ${sql.insert(updates)}
              on conflict (connection, day) do update set fetched_at = excluded.fetched_at, runners_json = excluded.runners_json`;
            }

            if (result.success.low) {
              yield* Cache.set(paused, key, {
                status: "Retry" as const,
                wait: Duration.minutes(5),
              });
              stopped = true;
            }
          }
        }

        if (!isFresh(day)) {
          partial ||= !allowed || (day >= from && day <= to);
          refreshFailed = true;
        }

        const runners = saved.get(day)?.runners_json;

        if (!runners) {
          continue;
        }

        allowed = true;

        if (period && day >= from && day <= to) {
          ownerDays.push({ day, runners });
        }
      }

      if (allowed) {
        available = true;
        results.push(...ownerDays);

        if (!period) {
          break;
        }
      }
    }

    if ((yield* SubscriptionRef.get(github.connection)) !== settings) {
      return null;
    }

    if (!available) {
      return refreshFailed ? "Unavailable" : null;
    }

    return period ? actionsReport(period, results, { partial }) : "Available";
  }, serial.withPermits(1));

  return Effect.fnUntraced(function* (period: ActionsPeriod | undefined) {
    if (!period && !demo) {
      const settings = yield* SubscriptionRef.get(github.connection);
      const keys = settings?.connections.map(connectionKey) ?? [];

      if (!keys.length) {
        return null;
      }

      const now = yield* DateTime.now;

      const recent = yield* sql`select 1 from github_actions_usage
        where ${sql.in("connection", keys)} and day = ${DateTime.formatIsoDateUtc(now)}
        and fetched_at > ${DateTime.toDate(DateTime.subtract(now, { hours: 1 }))} limit 1`;

      if (recent.length && (yield* SubscriptionRef.get(github.connection)) === settings) {
        return "Available" as const;
      }
    }

    return yield* read(period);
  });
});

export class ActionsUsageReader extends Context.Service<
  ActionsUsageReader,
  Effect.Success<typeof makeActionsUsage>
>()("fleetfrog/ActionsUsageReader") {
  static readonly layer = Layer.effect(this, makeActionsUsage);
}
