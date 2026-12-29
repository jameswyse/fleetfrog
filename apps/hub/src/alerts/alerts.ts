import { randomUUID } from "node:crypto";

import {
  Context,
  DateTime,
  Effect,
  Equal,
  Layer,
  Schema,
  Semaphore,
  Stream,
  Struct,
  SubscriptionRef,
} from "effect";
import { SqlClient } from "effect/sql";

import {
  ActiveAlert,
  alertConditions,
  alertPath,
  type AlertCondition,
  PastAlert,
  PastAlerts,
  type AlertDismissal,
  type PastAlertsQuery,
} from "@fleetfrog/protocol/domain/alert";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { alertChanges } from "./alertChanges.ts";

import type { Role } from "@fleetfrog/protocol/domain/user";

import type { StorageError } from "../persistence/storageFailure.ts";
import type { RecordChange } from "../settings/changeSettings.ts";
import type { AlertAnswer } from "./alertAnswer.ts";
import type { AlertChanges, OpenAlert } from "./alertChanges.ts";

export interface AlertReader {
  readonly role: Role;
  readonly signedIn: boolean;
}

const shownWithoutSignIn: ReadonlyArray<AlertCondition> = [
  "disk-nearly-full",
  "server-offline",
  "agent-update-failed",
  "checkouts-unavailable",
  "checkout-unreadable",
];

const visibleTo =
  ({ role, signedIn }: AlertReader) =>
  (alerts: ReadonlyArray<ActiveAlert>) =>
    role === "admin"
      ? alerts.filter(
          ({ condition }) => signedIn || shownWithoutSignIn.some((shown) => shown === condition),
        )
      : [];

const samePast = Schema.toEquivalence(PastAlerts);

const decodeOpen = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      ...Struct.omit(ActiveAlert.fields, ["path"]),
      subject: Schema.String,
      startedAt: Schema.DateTimeUtcFromDate,
      machineId: Schema.NullOr(MachineId),
    }),
  ),
);

const decodePast = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      ...Struct.omit(PastAlert.fields, ["path"]),
      startedAt: Schema.DateTimeUtcFromDate,
      endedAt: Schema.DateTimeUtcFromDate,
      machineId: Schema.NullOr(MachineId),
    }),
  ),
);

const decodePosition = Schema.decodeUnknownEffect(
  Schema.Tuple([Schema.Struct({ position: Schema.Int })]),
);

export class Alerts extends Context.Service<
  Alerts,
  {
    readonly settle: (answers: ReadonlyArray<AlertAnswer>) => Effect.Effect<void, StorageError>;
    readonly prune: (cutoff: DateTime.Utc) => Effect.Effect<void, StorageError>;
    readonly current: (reader: AlertReader) => Effect.Effect<ReadonlyArray<ActiveAlert>>;
    readonly withDismissed: (reader: AlertReader) => Effect.Effect<ReadonlyArray<ActiveAlert>>;
    readonly watch: (reader: AlertReader) => Stream.Stream<ReadonlyArray<ActiveAlert>>;
    readonly past: (
      reader: AlertReader,
      query: PastAlertsQuery,
    ) => Effect.Effect<PastAlerts, StorageError>;
    readonly watchPast: (
      reader: AlertReader,
      query: PastAlertsQuery,
    ) => Stream.Stream<PastAlerts, StorageError>;
    readonly dismiss: <R = never, E = never>(
      reader: AlertReader,
      dismissal: AlertDismissal,
      record: RecordChange<R>,
      check?: (alerts: ReadonlyArray<ActiveAlert>) => Effect.Effect<void, E, R>,
    ) => Effect.Effect<void, StorageError | E, R>;
  }
>()("fleetfrog/Alerts") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      const readOpen: Effect.Effect<
        ReadonlyArray<OpenAlert>,
        StorageError
      > = sql`select id,condition,subject,level,title,detail,path as "fixPath",
          started_at as "startedAt",machine_id as "machineId",dismissed_at is not null as dismissed from alerts where ended_at is null
          order by level='critical' desc,started_at desc,id`.pipe(Effect.flatMap(decodeOpen));

      const readActive = Effect.map(readOpen, (open) =>
        open.map(({ subject: _, ...alert }) => ({ ...alert, path: alertPath(alert.id) })),
      );

      const active = yield* SubscriptionRef.make<ReadonlyArray<ActiveAlert>>(yield* readActive);
      const oneAtATime = Semaphore.withPermits(yield* Semaphore.make(1), 1);
      let pending: AlertChanges["pending"] = new Map();

      const refresh = Effect.gen(function* () {
        const latest = yield* readActive;

        if (!Equal.equals(yield* SubscriptionRef.get(active), latest)) {
          yield* SubscriptionRef.set(active, latest);
        }
      });

      const withDismissed = (reader: AlertReader) =>
        Effect.map(SubscriptionRef.get(active), visibleTo(reader));

      const past = Effect.fn("Alerts.past")(function* (
        { role, signedIn }: AlertReader,
        { conditions, machines, including, limit }: PastAlertsQuery,
      ) {
        if (role !== "admin") {
          return { alerts: [], hasMore: false };
        }

        const matching = sql.and([
          sql`ended_at is not null`,
          ...(signedIn ? [] : [sql.in("condition", shownWithoutSignIn)]),
          ...(conditions.length > 0 ? [sql.in("condition", conditions)] : []),
          ...(machines.length > 0 ? [sql.in("machine_id", machines)] : []),
        ]);

        const [{ position }] = yield* sql`select count(*)::int as position from alerts
          where ${matching} and ended_at >= (select ended_at from alerts where id=${including})`.pipe(
          Effect.flatMap(decodePosition),
        );

        const size = Math.max(limit, position);

        const rows = yield* sql`select id,condition,level,title,detail,path as "fixPath",
          started_at as "startedAt",ended_at as "endedAt",ended_because as "endedBecause",
          machine_id as "machineId" from alerts where ${matching}
          order by ended_at desc,id limit ${size + 1}`.pipe(Effect.flatMap(decodePast));

        return {
          alerts: rows.slice(0, size).map((alert) => ({ ...alert, path: alertPath(alert.id) })),
          hasMore: rows.length > size,
        };
      });

      const save = Effect.fnUntraced(function* (
        { started, reworded, ended }: AlertChanges,
        now: DateTime.Utc,
      ) {
        for (const { id, because } of ended) {
          yield* sql`update alerts set ended_at=greatest(${DateTime.formatIso(now)},started_at),
            ended_because=${because} where id=${id}`;
        }

        for (const { id, title, detail, fixPath, machineId } of reworded) {
          yield* sql`update alerts set title=${title},detail=${detail},path=${fixPath},
            machine_id=${machineId} where id=${id}`;
        }

        for (const { condition, subject, startedAt, ...wording } of started) {
          yield* sql`insert into alerts ${sql.insert({
            id: randomUUID(),
            condition,
            subject,
            machine_id: wording.machineId,
            level: alertConditions[condition].level,
            title: wording.title,
            detail: wording.detail,
            path: wording.fixPath,
            started_at: DateTime.formatIso(startedAt),
          })}`;
        }
      }, sql.withTransaction);

      return {
        settle: Effect.fn("Alerts.settle")(function* (answers) {
          const now = yield* DateTime.now;
          const changes = alertChanges(answers, { open: yield* readOpen, pending, now });

          if (changes.started.length + changes.reworded.length + changes.ended.length > 0) {
            yield* save(changes, now);
          }

          pending = changes.pending;
          yield* refresh;
        }, oneAtATime),
        dismiss: Effect.fn("Alerts.dismiss")(function* (
          reader,
          { id, dismissed },
          record,
          check = () => Effect.void,
        ) {
          yield* Effect.gen(function* () {
            const listed = visibleTo(reader)(yield* readActive);
            yield* check(listed);
            const alert = listed.find((each) => each.id === id);

            if (alert === undefined || alert.dismissed === dismissed) {
              return;
            }

            yield* sql`update alerts set dismissed_at=${
              dismissed ? DateTime.formatIso(yield* DateTime.now) : null
            } where id=${id}`;
            yield* record({ _tag: "AlertDismissalChanged", title: alert.title, dismissed });
          }).pipe(sql.withTransaction);

          yield* refresh;
        }, oneAtATime),
        prune: (cutoff) =>
          sql`delete from alerts where ended_at < ${DateTime.formatIso(cutoff)}`.pipe(
            Effect.asVoid,
          ),
        current: (reader) =>
          Effect.map(withDismissed(reader), (alerts) =>
            alerts.filter(({ dismissed }) => !dismissed),
          ),
        withDismissed,
        past,
        watchPast: (reader, query) =>
          SubscriptionRef.changes(active).pipe(
            Stream.mapEffect(() => past(reader, query)),
            Stream.changesWith(samePast),
            Stream.withSpan("Alerts.watchPast"),
          ),
        watch: (reader) =>
          SubscriptionRef.changes(active).pipe(
            Stream.map(visibleTo(reader)),
            Stream.changesWith((left, right) => Equal.equals(left, right)),
            Stream.withSpan("Alerts.watch"),
          ),
      };
    }),
  );
}
