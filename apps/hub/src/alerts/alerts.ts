import { randomUUID } from "node:crypto";

import {
  Context,
  DateTime,
  Effect,
  Equal,
  Layer,
  Schema,
  Stream,
  Struct,
  SubscriptionRef,
} from "effect";
import { SqlClient } from "effect/sql";

import {
  ActiveAlert,
  alertConditions,
  type AlertCondition,
} from "@fleetfrog/protocol/domain/alert";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { alertChanges } from "./alertChanges.ts";

import type { Role } from "@fleetfrog/protocol/domain/user";

import type { StorageError } from "../persistence/storageFailure.ts";
import type { AlertAnswer } from "./alertAnswer.ts";
import type { AlertChanges, OpenAlert } from "./alertChanges.ts";

export interface AlertReader {
  readonly role: Role;
  readonly signedIn: boolean;
}

const shownWithoutSignIn: ReadonlySet<string> = new Set<AlertCondition>([
  "disk-nearly-full",
  "server-offline",
  "agent-update-failed",
  "checkouts-unavailable",
  "checkout-unreadable",
]);

const visibleTo =
  ({ role, signedIn }: AlertReader) =>
  (alerts: ReadonlyArray<ActiveAlert>) =>
    role === "admin"
      ? alerts.filter(({ condition }) => signedIn || shownWithoutSignIn.has(condition))
      : [];

const decodeOpen = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      ...ActiveAlert.fields,
      subject: Schema.String,
      startedAt: Schema.DateTimeUtcFromDate,
      machineId: Schema.NullOr(MachineId),
    }),
  ),
);

export class Alerts extends Context.Service<
  Alerts,
  {
    readonly settle: (answers: ReadonlyArray<AlertAnswer>) => Effect.Effect<void, StorageError>;
    readonly prune: (cutoff: DateTime.Utc) => Effect.Effect<void, StorageError>;
    readonly current: (reader: AlertReader) => Effect.Effect<ReadonlyArray<ActiveAlert>>;
    readonly watch: (reader: AlertReader) => Stream.Stream<ReadonlyArray<ActiveAlert>>;
  }
>()("fleetfrog/Alerts") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      const readOpen: Effect.Effect<
        ReadonlyArray<OpenAlert>,
        StorageError
      > = sql`select id,condition,subject,level,title,detail,path,started_at as "startedAt",
          machine_id as "machineId" from alerts where ended_at is null
          order by level='critical' desc,started_at desc,id`.pipe(Effect.flatMap(decodeOpen));

      const readActive = Effect.map(readOpen, (open) => open.map(Struct.omit(["subject"])));
      const active = yield* SubscriptionRef.make<ReadonlyArray<ActiveAlert>>(yield* readActive);
      let pending: AlertChanges["pending"] = new Map();

      const save = Effect.fnUntraced(function* (
        { started, reworded, ended }: AlertChanges,
        now: DateTime.Utc,
      ) {
        for (const { id, because } of ended) {
          yield* sql`update alerts set ended_at=greatest(${DateTime.formatIso(now)},started_at),
            ended_because=${because} where id=${id}`;
        }

        for (const { id, title, detail, path, machineId } of reworded) {
          yield* sql`update alerts set title=${title},detail=${detail},path=${path},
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
            path: wording.path,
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
          const latest = yield* readActive;

          if (!Equal.equals(yield* SubscriptionRef.get(active), latest)) {
            yield* SubscriptionRef.set(active, latest);
          }
        }),
        prune: (cutoff) =>
          sql`delete from alerts where ended_at < ${DateTime.formatIso(cutoff)}`.pipe(
            Effect.asVoid,
          ),
        current: (reader) => Effect.map(SubscriptionRef.get(active), visibleTo(reader)),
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
