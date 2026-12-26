import { Cache, Context, DateTime, Duration, Effect, Exit, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { ReportedCheckout, type Checkout } from "@fleetfrog/protocol/domain/checkout";
import { maximumReportedItems } from "@fleetfrog/protocol/domain/reported";

import { JsonColumn } from "../persistence/database.ts";

import type { MachineId } from "@fleetfrog/protocol/domain/machine";

import type { StorageError } from "../persistence/storageFailure.ts";

const rereadAfter = Duration.minutes(5);

const CheckoutJson = JsonColumn(ReportedCheckout);
const encodeCheckout = Schema.encodeSync(CheckoutJson);

const decodePaths = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ path: Schema.String })),
);

const decodeRows = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ checkout_json: CheckoutJson, unavailable: Schema.Boolean })),
);

interface StatusChanges {
  readonly machineId: MachineId;
  readonly changed: ReadonlyArray<Checkout>;
  readonly removedPaths: ReadonlyArray<string>;
  readonly unavailablePaths?: ReadonlyArray<string>;
}

export class CheckoutStore extends Context.Service<
  CheckoutStore,
  {
    readonly onMachine: (
      machineId: MachineId,
      fresh?: boolean,
    ) => Effect.Effect<ReadonlyMap<string, Checkout>, StorageError>;
    readonly replace: (inventory: {
      readonly machineId: MachineId;
      readonly checkouts: ReadonlyArray<Checkout>;
    }) => Effect.Effect<void, StorageError>;
    readonly forget: (selection: {
      readonly machineId: MachineId;
      readonly path: string;
      readonly scannedAt: DateTime.Utc;
    }) => Effect.Effect<void, StorageError>;
    readonly apply: (changes: StatusChanges) => Effect.Effect<void, StorageError>;
  }
>()("fleetfrog/CheckoutStore") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      const upsert = (machineId: MachineId, checkouts: ReadonlyArray<Checkout>) =>
        Effect.forEach(
          checkouts,
          (checkout) =>
            sql`insert into checkouts ${sql.insert({
              machine_id: machineId,
              path: checkout.path,
              checkout_json: encodeCheckout(checkout),
            })} on conflict (machine_id, path) do update set checkout_json = excluded.checkout_json, unavailable = false`,
          { discard: true },
        );

      const readCheckouts = (machineId: MachineId) =>
        sql`select checkout_json, unavailable from checkouts where machine_id = ${machineId}`.pipe(
          Effect.flatMap(decodeRows),
          Effect.map(
            (rows) =>
              new Map<string, Checkout>(
                rows.map(({ checkout_json, unavailable }) => [
                  checkout_json.path,
                  unavailable ? { ...checkout_json, unavailable: true } : checkout_json,
                ]),
              ),
          ),
        );

      const checkoutsByMachine = yield* Cache.makeWith(readCheckouts, {
        capacity: Number.POSITIVE_INFINITY,
        timeToLive: (exit) => (Exit.isSuccess(exit) ? rereadAfter : Duration.zero),
      });

      const write = <A, E, R>(
        change: Effect.Effect<A, E, R>,
        { machineId }: { readonly machineId: MachineId },
      ) =>
        change.pipe(
          sql.withTransaction,
          Effect.ensuring(Cache.invalidate(checkoutsByMachine, machineId)),
        );

      const applyChanges = Effect.fn("CheckoutStore.apply")(function* ({
        machineId,
        changed,
        removedPaths,
        unavailablePaths = [],
      }: StatusChanges) {
        yield* sql`select id from machines where id = ${machineId} for no key update`;

        if (removedPaths.length > 0) {
          yield* sql`delete from checkouts where machine_id = ${machineId} and ${sql.in("path", removedPaths)}`;
        }

        if (unavailablePaths.length > 0) {
          yield* sql`update checkouts set unavailable = true where machine_id = ${machineId}
            and not unavailable and ${sql.in("path", unavailablePaths)}`;
        }

        const stored = new Set(
          (yield* sql`select path from checkouts where machine_id = ${machineId}`.pipe(
            Effect.flatMap(decodePaths),
          )).map(({ path }) => path),
        );

        let room = maximumReportedItems - stored.size;

        const kept = changed.filter((checkout) => {
          if (stored.has(checkout.path)) {
            return true;
          }

          room -= 1;

          return room >= 0;
        });

        yield* upsert(machineId, kept);
      }, write);

      return {
        onMachine: Effect.fnUntraced(function* (machineId, fresh) {
          if (fresh) {
            return yield* readCheckouts(machineId);
          }

          return yield* Cache.get(checkoutsByMachine, machineId);
        }),
        replace: Effect.fn("CheckoutStore.replace")(function* ({ machineId, checkouts }) {
          yield* sql`select id from machines where id = ${machineId} for no key update`;
          yield* sql`delete from checkouts where machine_id = ${machineId}`;
          yield* upsert(machineId, checkouts);
        }, write),
        forget: Effect.fn("CheckoutStore.forget")(function* ({ machineId, path, scannedAt }) {
          yield* sql`select id from machines where id = ${machineId} for no key update`;
          yield* sql`delete from checkouts where machine_id = ${machineId} and path = ${path}
            and unavailable and checkout_json::json->>'scannedAt' = ${DateTime.formatIso(scannedAt)}`;
        }, write),
        apply: (report) =>
          report.changed.length === 0 &&
          report.removedPaths.length === 0 &&
          !report.unavailablePaths?.length
            ? Effect.void
            : applyChanges(report),
      };
    }),
  );
}
