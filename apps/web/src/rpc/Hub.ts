import {
  Cause,
  Context,
  DateTime,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Predicate,
  Result,
  Schedule,
  Schema,
  type Scope,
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

export class HubRequestFailed extends Schema.TaggedError<
  HubRequestFailed,
  { readonly brand: unique symbol }
>()("HubRequestFailed", {
  message: Schema.String,
}) {}

export class HubRequestUnconfirmed extends Schema.TaggedError<
  HubRequestUnconfirmed,
  { readonly brand: unique symbol }
>()("HubRequestUnconfirmed", {}) {
  override get message() {
    return "The hub didn't confirm the request. It may have applied your change. Reload and check the result before you try again.";
  }
}

export type HubRequestError = HubRequestFailed | HubRequestUnconfirmed;

type Write<A> = (client: DashboardClient) => Effect.Effect<A, DashboardError | string>;

export function makeHubClient(
  current: SubscriptionRef.SubscriptionRef<DashboardClient | null>,
  scope: Scope.Scope,
) {
  const connected = SubscriptionRef.get(current).pipe(
    Effect.flatMap((client) =>
      client === null
        ? Effect.fail(new HubRequestFailed({ message: unreachable }))
        : Effect.succeed(client),
    ),
  );

  function run<A>(client: DashboardClient, call: Write<A>) {
    return call(client).pipe(
      Effect.catchCause((cause) => {
        const error = Cause.findError(cause);

        if (Result.isFailure(error)) {
          return Effect.fail(new HubRequestUnconfirmed());
        }

        const failure = error.success;

        if (Predicate.isString(failure)) {
          return Effect.fail(new HubRequestFailed({ message: failure }));
        }

        return Effect.fail(
          failure._tag === "RpcClientError" || failure._tag === "StorageUnavailable"
            ? new HubRequestUnconfirmed()
            : new HubRequestFailed({ message: describeCause(Cause.fail(failure)) }),
        );
      }),
    );
  }

  const request = Effect.fn("Hub.request")(function* <A>(
    call: (rpc: DashboardClient) => Effect.Effect<A, DashboardError>,
  ) {
    return yield* run(yield* connected, call);
  });

  const write = Effect.fn("Hub.write")(function* <A>(call: Write<A>) {
    const client = yield* connected;
    const writing = yield* run(client, call).pipe(Effect.forkIn(scope, { startImmediately: true }));

    return yield* Fiber.join(writing).pipe(
      Effect.onInterrupt(() =>
        Fiber.await(writing).pipe(
          Effect.flatMap((exit) =>
            Exit.isSuccess(exit)
              ? Effect.logInfo("The hub confirmed a write after the page closed.")
              : Effect.logWarning("A write failed or went unconfirmed after the page closed."),
          ),
          Effect.forkIn(scope),
        ),
      ),
    );
  });

  function watch<A>(open: (rpc: DashboardClient) => Stream.Stream<A>) {
    return SubscriptionRef.changes(current).pipe(
      Stream.switchMap((rpc) =>
        rpc === null
          ? Stream.empty
          : open(rpc).pipe(Stream.catchCauseIf(Cause.hasInterruptsOnly, () => Stream.empty)),
      ),
    );
  }

  return { request, write, watch };
}

const makeHub = Effect.gen(function* () {
  const session = yield* SessionService;
  const state = yield* SubscriptionRef.make(initial);
  const runs = yield* SubscriptionRef.make(empty);
  const client = yield* SubscriptionRef.make<DashboardClient | null>(null);

  const connect = Effect.gen(function* () {
    const { connected, opened, dropped } = yield* dashboardSocket;
    yield* Deferred.await(opened).pipe(
      Effect.andThen(SubscriptionRef.set(client, connected)),
      Effect.forkScoped,
    );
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
        yield* SubscriptionRef.set(client, null);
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
    ...makeHubClient(client, yield* Effect.scope),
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
