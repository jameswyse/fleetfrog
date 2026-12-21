import { useSyncExternalStore } from "react";

import { DateTime, Deferred, Duration, Effect, Stream } from "effect";

import { describeCause, unreachable } from "./dashboardClient.ts";
import { dashboardSocket, isSchemaMismatch } from "./dashboardSocket.ts";
import { refreshSession, whenAccessible } from "./session.ts";

import type { RunsSnapshot } from "@fleetfrog/protocol/domain/activity";
import type { Fleet } from "@fleetfrog/protocol/domain/fleet";

import type { DashboardClient, DashboardError } from "./dashboardClient.ts";

export type FleetSnapshot = { readonly fleet: Fleet; readonly receivedAt: DateTime.Utc };

export type HubState =
  | { readonly _tag: "Connecting" }
  | { readonly _tag: "Live"; readonly snapshot: FleetSnapshot }
  | { readonly _tag: "Reconnecting"; readonly snapshot: FleetSnapshot | null };

const retryDelay = Duration.seconds(2);

const noRuns: RunsSnapshot = { activeBatches: [], active: [], latest: [] };

let state: HubState = { _tag: "Connecting" };
let client: DashboardClient | null = null;
let runs: RunsSnapshot = noRuns;
const listeners = new Set<() => void>();
let outdated = false;

function notify() {
  for (const listener of listeners) {
    listener();
  }
}

function setState(next: HubState) {
  state = next;
  notify();
}

export function knownFleet(hub: HubState): Fleet | null {
  return hub._tag === "Connecting" ? null : (hub.snapshot?.fleet ?? null);
}

function subscribe(listener: () => void) {
  listeners.add(listener);

  return () => listeners.delete(listener);
}

export function useHub(): HubState {
  return useSyncExternalStore(subscribe, () => state);
}

export function useRuns(): RunsSnapshot {
  return useSyncExternalStore(subscribe, () => runs);
}

export function useDashboardOutdated(): boolean {
  return useSyncExternalStore(subscribe, () => outdated);
}

export function useHubClient(): DashboardClient | null {
  return useSyncExternalStore(subscribe, () => client);
}

const session = Effect.gen(function* () {
  const { connected, dropped } = yield* dashboardSocket;
  client = connected;
  notify();
  yield* Effect.all(
    [
      connected
        .WatchFleet()
        .pipe(
          Stream.runForEach((fleet) =>
            DateTime.now.pipe(
              Effect.map((receivedAt) =>
                setState({ _tag: "Live", snapshot: { fleet, receivedAt } }),
              ),
            ),
          ),
        ),
      connected.WatchRuns().pipe(
        Stream.runForEach((snapshot) =>
          Effect.sync(() => {
            runs = snapshot;
            notify();
          }),
        ),
      ),
    ],
    { concurrency: "unbounded", discard: true },
  ).pipe(Effect.raceFirst(Deferred.await(dropped)));
}).pipe(
  Effect.scoped,
  Effect.ensuring(
    Effect.sync(() => {
      client = null;
      setState({
        _tag: "Reconnecting",
        snapshot: state._tag === "Connecting" ? null : state.snapshot,
      });
    }),
  ),
);

function forget() {
  runs = noRuns;
  setState({ _tag: "Connecting" });
}

export function startHubConnection(): void {
  Effect.runFork(
    Effect.promise(whenAccessible).pipe(
      Effect.andThen(session),
      Effect.catchCause((cause) =>
        Effect.sync(() => {
          if (isSchemaMismatch(cause) && !outdated) {
            outdated = true;
            notify();
          }
        }).pipe(Effect.andThen(Effect.logWarning("Hub connection lost", cause))),
      ),
      Effect.andThen(Effect.sleep(retryDelay)),
      Effect.andThen(Effect.promise(refreshSession)),
      Effect.tap((current) =>
        Effect.sync(() => {
          if (current._tag === "Known" && current.session._tag === "SignedOut") {
            forget();
          }
        }),
      ),
      Effect.forever,
    ),
  );
}

export type HubResult<A> =
  | { readonly _tag: "Success"; readonly value: A }
  | { readonly _tag: "Failure"; readonly message: string };

export function requestHub<A>(
  call: (hub: DashboardClient) => Effect.Effect<A, DashboardError>,
): Promise<HubResult<A>> {
  if (client === null) {
    return Promise.resolve({ _tag: "Failure", message: unreachable });
  }

  return Effect.runPromise(
    call(client).pipe(
      Effect.matchCauseEffect({
        onSuccess: (value) => Effect.succeed<HubResult<A>>({ _tag: "Success", value }),
        onFailure: (cause) =>
          Effect.logWarning("Hub request failed", cause).pipe(
            Effect.as<HubResult<A>>({ _tag: "Failure", message: describeCause(cause) }),
          ),
      }),
    ),
  );
}
