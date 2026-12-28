import { Effect, Layer, Stream, SubscriptionRef } from "effect";
import { FetchHttpClient } from "effect/http";

import { DashboardPresence } from "../dashboard/dashboardPresence.ts";
import { keepReadingSandboxes } from "./keepReadingSandboxes.ts";
import { nothingRead, SandboxConnections, type SandboxReadings } from "./sandboxConnections.ts";

import type { SandboxProvider } from "@fleetfrog/protocol/domain/sandbox";

const hosts = new Map<string, SandboxProvider>([
  ["boat.dev", "boat"],
  ["exe.dev", "exeDev"],
  ["api.sprites.dev", "fly"],
]);

export type TestProviders = Partial<
  Record<SandboxProvider, { readonly key: string; readonly fetch: typeof globalThis.fetch }>
>;

export const fetchFrom =
  (providers: TestProviders): typeof globalThis.fetch =>
  (input, init) => {
    const request = new Request(input, init);
    const provider = hosts.get(new URL(request.url).hostname);
    const answering = provider && providers[provider];

    return answering === undefined
      ? Promise.reject(new Error("Nothing answers at that address."))
      : answering.fetch(request);
  };

export const testSandboxReadings = Effect.fnUntraced(function* (providers: TestProviders) {
  const connect = Effect.fnUntraced(function* (provider: SandboxProvider) {
    const key = providers[provider]?.key;

    const connection = yield* SubscriptionRef.make<{ readonly key: string } | null>(
      key === undefined ? null : { key },
    );

    const readings = yield* SubscriptionRef.make(nothingRead);

    const until = (matches: (current: SandboxReadings) => boolean) =>
      SubscriptionRef.changes(readings).pipe(
        Stream.filter(matches),
        Stream.runHead,
        Effect.andThen(SubscriptionRef.get(readings)),
      );

    return {
      store: {
        connection,
        readForUpdate: SubscriptionRef.get(connection),
        save: () => Effect.die("These tests don't save connections."),
      },
      readings,
      until,
      current: SubscriptionRef.get(readings),
    };
  });

  const connections = yield* Effect.all({
    boat: connect("boat"),
    exeDev: connect("exeDev"),
    fly: connect("fly"),
  });

  const context = yield* Layer.build(DashboardPresence.layer);

  return yield* Effect.gen(function* () {
    const presence = yield* DashboardPresence;

    yield* keepReadingSandboxes.pipe(
      Effect.provideService(SandboxConnections, connections),
      Effect.provideService(FetchHttpClient.Fetch, fetchFrom(providers)),
      Effect.forkScoped,
    );

    return { ...connections, open: Effect.forkScoped(Stream.runDrain(presence.watch)) };
  }).pipe(Effect.provideContext(context));
});
