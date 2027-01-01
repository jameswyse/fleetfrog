import {
  Cause,
  Context,
  DateTime,
  Deferred,
  Effect,
  Exit,
  Layer,
  Option,
  Predicate,
  PubSub,
  Data,
  Record,
  Result,
  Schedule,
  Schema,
  type Scope,
  Semaphore,
  Stream,
  Struct,
  SubscriptionRef,
} from "effect";
import { RpcClientError } from "effect/rpc";
import { Query } from "effect/ui";

import { RunsSnapshot, type BatchId, type BatchRequest } from "@fleetfrog/protocol/domain/activity";
import { Fleet, Machine } from "@fleetfrog/protocol/domain/fleet";
import { fleetsFrom, fleetViewHeader } from "@fleetfrog/protocol/domain/fleetChange";
import { PollingSettings } from "@fleetfrog/protocol/domain/polling";
import { iconHeader, iconVersion } from "@fleetfrog/protocol/domain/savedIcon";

import {
  describeCause,
  unreachable,
  type DashboardClient,
  type DashboardError,
} from "./dashboardClient.ts";
import { dashboardSocket, isSchemaMismatch } from "./dashboardSocket.ts";
import { runWrite, type WriteOptions } from "./runWrite.ts";
import { SessionService, viewer } from "./SessionService.ts";

import type { WriteProblem } from "./lateFailures.ts";

const Failed = Schema.TaggedStruct("Failed", { message: Schema.String, retrying: Schema.Boolean });

export const watchResult = <A extends Schema.Top>(value: A) =>
  Schema.Union([Failed, Schema.TaggedStruct("Ready", { value })]);

const feedFailure = (error: DashboardError, retrying: boolean) =>
  Stream.make(Failed.make({ retrying, message: describeCause(Cause.fail(error)) }));

const Snapshot = Schema.Struct({ fleet: Fleet, receivedAt: Schema.DateTimeUtc });

export const HubState = Schema.Struct({
  status: Schema.Literals(["Connecting", "Live", "Restarting", "Reconnecting", "Outdated"]),
  snapshot: Schema.NullOr(Snapshot),
});
export type HubState = typeof HubState.Type;
const initial: HubState = { status: "Connecting", snapshot: null };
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

export const HubRequestError = Schema.Union([HubRequestFailed, HubRequestUnconfirmed]);
export type HubRequestError = typeof HubRequestError.Type;

export class WriteRejected<const Reason> extends Data.TaggedError("WriteRejected")<{
  readonly reason: Reason;
}> {
  constructor(reason: Reason) {
    super({ reason });
  }
}

type WriteError = DashboardError | HubRequestFailed | WriteRejected<unknown>;

export function requestError<E extends WriteError>(cause: Cause.Cause<E>) {
  const error = Cause.findError(cause);

  if (Result.isFailure(error)) {
    return new HubRequestUnconfirmed();
  }

  const failure = error.success;

  if (Predicate.isTagged(failure, "WriteRejected") || failure instanceof HubRequestFailed) {
    return failure;
  }

  return failure._tag === "RpcClientError" || failure._tag === "StorageUnavailable"
    ? new HubRequestUnconfirmed()
    : new HubRequestFailed({ message: describeCause(Cause.fail<DashboardError>(failure)) });
}

export function writeProblem(
  error: HubRequestError | { readonly _tag: "WriteRejected" },
): WriteProblem {
  switch (error._tag) {
    case "HubRequestFailed":
      return { _tag: "Refused", reason: error.message };
    case "WriteRejected":
      return { _tag: "Refused", reason: null };
    case "HubRequestUnconfirmed":
      return { _tag: "Unconfirmed" };

    default: {
      const _exhaustive: never = error;

      return _exhaustive;
    }
  }
}

type Write<A, E> = (client: DashboardClient) => Effect.Effect<A, E>;

export const makeHubClient = Effect.fnUntraced(function* (
  current: SubscriptionRef.SubscriptionRef<DashboardClient | null>,
  scope: Scope.Scope,
) {
  const started = yield* PubSub.unbounded<BatchId>();

  const connected = SubscriptionRef.get(current).pipe(
    Effect.filterOrFail(Predicate.isNotNull, () => new HubRequestFailed({ message: unreachable })),
  );

  const connectedSoon = SubscriptionRef.changes(current).pipe(
    Stream.filter(Predicate.isNotNull),
    Stream.runHead,
    Effect.timeoutOption("10 seconds"),
    Effect.map(Option.flatten),
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.fail(new HubRequestFailed({ message: unreachable })),
        onSome: Effect.succeed,
      }),
    ),
  );

  function run<A, E extends WriteError>(client: DashboardClient, call: Write<A, E>) {
    return call(client).pipe(Effect.catchCause((cause) => Effect.fail(requestError(cause))));
  }

  const request = Effect.fn("Hub.request")(function* <A>(
    call: (rpc: DashboardClient) => Effect.Effect<A, DashboardError>,
  ) {
    return yield* run(yield* connectedSoon, call);
  });

  const write = Effect.fn("Hub.write")(function* <A, E extends WriteError>(
    call: Write<A, E>,
    options?: WriteOptions,
  ) {
    const client = yield* connected;

    return yield* runWrite(scope, run(client, call), writeProblem, options);
  });

  const intervalLocks = yield* Effect.all(
    Record.map(PollingSettings.fields, () => Semaphore.make(1)),
  );

  const saveInterval = (name: keyof PollingSettings, seconds: number) =>
    write((client) =>
      intervalLocks[name].withPermit(client.UpdatePolling({ patch: { [name]: seconds } })),
    );

  function watch<A>(open: (rpc: DashboardClient) => Stream.Stream<A, DashboardError>) {
    return SubscriptionRef.changes(current).pipe(
      Stream.switchMap((rpc) => {
        if (rpc === null) {
          return Stream.empty;
        }

        return Stream.suspend(() => open(rpc)).pipe(
          Stream.map((value) => ({ _tag: "Ready" as const, value })),
          Stream.catchIf(
            (error) =>
              error._tag === "StorageUnavailable" ||
              (error._tag === "RpcClientError" && error.reason._tag !== "SocketCloseError"),
            (error) => feedFailure(error, true),
          ),
          Stream.repeat(Schedule.spaced("2 seconds")),
          Stream.catch((error) =>
            error._tag === "RpcClientError" ? Stream.empty : feedFailure(error, false),
          ),
          Stream.catchCauseIf(Cause.hasInterruptsOnly, () => Stream.empty),
        );
      }),
    );
  }

  const startBatch = Effect.fn("Hub.startBatch")(function* (batch: BatchRequest, task: string) {
    const { batchId } = yield* write(
      (client) =>
        client
          .StartBatch({ request: batch })
          .pipe(Effect.tap((accepted) => PubSub.publish(started, accepted.batchId))),
      { task },
    );

    return batchId;
  });

  return {
    request,
    write,
    watch,
    saveInterval,
    startBatch,
    startedBatches: Stream.fromPubSub(started),
  };
});

const goingAway = 1001;

function hubShutDown(cause: Cause.Cause<unknown>) {
  const error = Cause.findError(cause);

  return (
    Result.isSuccess(error) &&
    error.success instanceof RpcClientError.RpcClientError &&
    error.success.reason._tag === "SocketCloseError" &&
    error.success.reason.code === goingAway
  );
}

export function statusAfterDisconnect(
  exit: Exit.Exit<unknown, unknown>,
  previous: HubState["status"],
): HubState["status"] {
  if (Exit.isFailure(exit) && isSchemaMismatch(exit.cause)) {
    return "Outdated";
  }

  return previous === "Restarting" || (Exit.isFailure(exit) && hubShutDown(exit.cause))
    ? "Restarting"
    : "Reconnecting";
}

const makeHub = Effect.gen(function* () {
  const session = yield* SessionService;
  const state = yield* SubscriptionRef.make({ ...initial, detailed: false });
  const repositoryReaders = yield* SubscriptionRef.make(0);
  const runs = yield* SubscriptionRef.make(empty);
  const client = yield* SubscriptionRef.make<DashboardClient | null>(null);

  const connect = Effect.gen(function* () {
    const { connected, opened } = yield* dashboardSocket;
    yield* Deferred.await(opened).pipe(
      Effect.andThen(SubscriptionRef.set(client, connected)),
      Effect.forkScoped,
    );
    yield* Effect.raceAllFirst([
      SubscriptionRef.changes(repositoryReaders).pipe(
        Stream.map((readers) => readers > 0),
        Stream.changes,
        Stream.switchMap((detailed) =>
          connected
            .WatchFleet(undefined, {
              headers: {
                [iconHeader]: iconVersion,
                [fleetViewHeader]: detailed ? "batched" : "overview",
              },
            })
            .pipe(
              fleetsFrom,
              Stream.map((fleet) => ({ fleet, detailed })),
            ),
        ),
        Stream.runForEach(({ fleet, detailed }) =>
          DateTime.now.pipe(
            Effect.flatMap((receivedAt) =>
              SubscriptionRef.update(state, (s) => ({
                ...s,
                detailed,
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
    ]);
  }).pipe(
    Effect.scoped,
    Effect.onExit((exit) =>
      SubscriptionRef.set(client, null).pipe(
        Effect.andThen(
          SubscriptionRef.update(state, (s) => ({
            ...s,
            status: statusAfterDisconnect(exit, s.status),
          })),
        ),
      ),
    ),
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.logWarning("Hub connection lost"),
    ),
  );

  const reconnect = Effect.gen(function* () {
    if ((yield* SubscriptionRef.get(state)).status === "Outdated") {
      return yield* Effect.never;
    }

    const { hubAway } = yield* session.refresh();

    if (hubAway) {
      return yield* SubscriptionRef.update(state, (s) => ({ ...s, status: "Restarting" as const }));
    }

    return yield* viewer(yield* session.current) === null ? Effect.never : connect;
  });

  yield* session.changes.pipe(
    Stream.map(viewer),
    Stream.changes,
    Stream.switchMap((owner) =>
      Stream.fromEffect(
        Effect.gen(function* () {
          yield* SubscriptionRef.set(state, { ...initial, detailed: false });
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

  const fleet: Stream.Stream<HubState> = SubscriptionRef.changes(state);

  return {
    ...(yield* makeHubClient(client, yield* Effect.scope)),
    fleet,
    repositories: Stream.unwrap(
      Effect.gen(function* () {
        yield* Effect.acquireRelease(
          SubscriptionRef.update(repositoryReaders, (n) => n + 1),
          () => SubscriptionRef.update(repositoryReaders, (n) => n - 1),
        );

        return SubscriptionRef.changes(state).pipe(
          Stream.map((value): HubState =>
            value.detailed
              ? value
              : {
                  status: value.status === "Live" ? ("Connecting" as const) : value.status,
                  snapshot: null,
                },
          ),
        );
      }),
    ),
    runs: SubscriptionRef.changes(runs).pipe(Stream.dropWhile((snapshot) => snapshot === empty)),
  };
});

export class Hub extends Context.Service<Hub, Effect.Success<typeof makeHub>>()("web/Hub") {
  static readonly layer = Layer.effect(this, makeHub);
}
export class LiveFleet extends Query.StreamService<LiveFleet>()("web/LiveFleet", {
  args: { repositories: Schema.optionalKey(Schema.Literal(true)) },
  success: HubState,
  idleTimeToLive: "30 seconds",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ repositories }) =>
          repositories ? hub.repositories : hub.fleet,
    ),
  );
}

export class MachineIcons extends Query.StreamService<MachineIcons>()("web/MachineIcons", {
  args: {},
  success: Schema.Array(Machine.mapFields(Struct.pick(["id", "customIcon", "info"]))),
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) => () =>
        hub.fleet.pipe(
          Stream.map(({ snapshot }) =>
            (snapshot?.fleet.machines ?? []).map(Struct.pick(["id", "customIcon", "info"])),
          ),
          Stream.changes,
        ),
    ),
  );
}

export class LiveRuns extends Query.StreamService<LiveRuns>()("web/LiveRuns", {
  args: {},
  success: RunsSnapshot,
}) {
  static readonly layer = this.toLayer(Effect.map(Hub, (hub) => () => hub.runs));
}
