import {
  Cause,
  Context,
  DateTime,
  Deferred,
  Effect,
  Layer,
  Ref,
  Schedule,
  Schema,
  Stream,
  SubscriptionRef,
} from "effect";
import { Query } from "effect/ui";

import { RunsSnapshot } from "@fleetfrog/protocol/domain/activity";
import { Fleet } from "@fleetfrog/protocol/domain/fleet";

import {
  describeCause,
  unreachable,
  type DashboardClient,
  type DashboardError,
} from "./dashboardClient.ts";
import { dashboardSocket, isSchemaMismatch } from "./dashboardSocket.ts";
import { SessionService, viewer } from "./SessionService.ts";

const Snapshot = Schema.Struct({ fleet: Fleet, receivedAt: Schema.DateTimeUtc });

export const HubState = Schema.Struct({
  status: Schema.Literals(["Connecting", "Live", "Reconnecting"]),
  snapshot: Schema.NullOr(Snapshot),
  outdated: Schema.Boolean,
});
export type HubState = typeof HubState.Type;
const initial: HubState = { status: "Connecting", snapshot: null, outdated: false };
const empty: RunsSnapshot = { active: [], activeBatches: [], latest: [] };

const unconfirmed =
  "The hub didn't confirm the request. It may have applied the change. Check before you try again.";

export function makeRequest(current: Effect.Effect<DashboardClient | null>) {
  return Effect.fn("Hub.request")(function* <A, E extends DashboardError>(
    call: (rpc: DashboardClient) => Effect.Effect<A, E>,
  ) {
    const rpc = yield* current;

    if (rpc === null) {
      return yield* Effect.fail(unreachable);
    }

    return yield* call(rpc).pipe(
      Effect.catchCause((cause) => {
        const disconnected =
          Cause.hasInterruptsOnly(cause) ||
          cause.reasons.some(
            (reason) => Cause.isFailReason(reason) && reason.error._tag === "RpcClientError",
          );

        return Effect.fail(disconnected ? unconfirmed : describeCause(cause));
      }),
    );
  });
}

const makeHub = Effect.gen(function* () {
  const session = yield* SessionService;
  const state = yield* SubscriptionRef.make(initial);
  const runs = yield* SubscriptionRef.make(empty);
  const client = yield* Ref.make<DashboardClient | null>(null);

  const connect = Effect.gen(function* () {
    const { connected, dropped } = yield* dashboardSocket;
    yield* Ref.set(client, connected);
    yield* Effect.raceAllFirst([
      connected.WatchFleet().pipe(
        Stream.runForEach((fleet) =>
          DateTime.now.pipe(
            Effect.flatMap((receivedAt) =>
              SubscriptionRef.update(state, (s) => ({
                ...s,
                status: "Live" as const,
                snapshot: { fleet, receivedAt },
              })),
            ),
          ),
        ),
      ),
      connected
        .WatchRuns()
        .pipe(Stream.runForEach((snapshot) => SubscriptionRef.set(runs, snapshot))),
      Deferred.await(dropped),
    ]);
  }).pipe(
    Effect.scoped,
    Effect.tapCause((cause) =>
      isSchemaMismatch(cause)
        ? SubscriptionRef.update(state, (s) => ({ ...s, outdated: true }))
        : Effect.void,
    ),
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.logWarning("Hub connection lost"),
    ),
    Effect.ensuring(
      Effect.gen(function* () {
        yield* Ref.set(client, null);
        yield* SubscriptionRef.update(state, (s) => ({ ...s, status: "Reconnecting" as const }));
      }),
    ),
  );

  const reconnect = Effect.andThen(
    session.refresh,
    Effect.flatMap(session.current, (current) =>
      viewer(current) === null ? Effect.never : connect,
    ),
  );

  yield* session.changes.pipe(
    Stream.map(viewer),
    Stream.changes,
    Stream.switchMap((owner) =>
      Stream.fromEffect(
        Effect.gen(function* () {
          yield* SubscriptionRef.set(state, initial);
          yield* SubscriptionRef.set(runs, empty);

          if (owner !== null) {
            yield* connect;
            yield* reconnect.pipe(
              Effect.repeat(Schedule.spaced("2 seconds")),
              Effect.delay("2 seconds"),
            );
          }
        }),
      ),
    ),
    Stream.runDrain,
    Effect.forkScoped,
  );

  return {
    request: makeRequest(Ref.get(client)),
    fleet: SubscriptionRef.changes(state),
    runs: SubscriptionRef.changes(runs),
  };
});

export class Hub extends Context.Service<Hub, Effect.Success<typeof makeHub>>()("web/Hub") {
  static readonly layer = Layer.effect(this, makeHub);
}
export class LiveFleet extends Query.StreamService<LiveFleet>()("web/LiveFleet", {
  args: {},
  success: HubState,
}) {
  static readonly layer = this.toLayer(Effect.map(Hub, (hub) => () => hub.fleet));
}
export class LiveRuns extends Query.StreamService<LiveRuns>()("web/LiveRuns", {
  args: {},
  success: RunsSnapshot,
}) {
  static readonly layer = this.toLayer(Effect.map(Hub, (hub) => () => hub.runs));
}
