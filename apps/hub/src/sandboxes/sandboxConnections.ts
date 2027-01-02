import { Context, Effect, Latch, Layer, Schema, SubscriptionRef } from "effect";

import {
  BoatKey,
  ExeDevToken,
  FlyToken,
  type SandboxProvider,
  type SandboxReading,
} from "@fleetfrog/protocol/domain/sandbox";

import {
  makeConnectionStore,
  type ConnectionColumn,
  type ConnectionStore,
} from "../connections/connectionStore.ts";

import type { ConnectionFailure } from "../connections/connectionFailure.ts";

export interface SandboxReadings {
  readonly reading: SandboxReading | null;
  readonly failure: ConnectionFailure | null;
}

type Connection = { readonly key: string };

export const snapshot = (
  connection: Connection | null,
  { reading, failure }: SandboxReadings = { reading: null, failure: null },
  freshUntil = 0,
) => ({
  reading,
  failure,
  freshUntil,
  requested: Latch.makeUnsafe(),
  belongsTo: (current: Connection) => current === connection,
});

export interface SandboxConnection {
  readonly store: ConnectionStore<Connection>;
  readonly readings: SubscriptionRef.SubscriptionRef<ReturnType<typeof snapshot>>;
}

export const SandboxKey = (key: Schema.Codec<string>) => Schema.Struct({ key });

const connect = (column: ConnectionColumn, key: Schema.Codec<string>) =>
  Effect.all({
    store: makeConnectionStore(column, SandboxKey(key)),
    readings: SubscriptionRef.make(snapshot(null)),
  });

export class SandboxConnections extends Context.Service<
  SandboxConnections,
  Readonly<Record<SandboxProvider, SandboxConnection>>
>()("fleetfrog/SandboxConnections") {
  static readonly layer = Layer.effect(this)(
    Effect.all({
      boat: connect("boat_json", BoatKey),
      exeDev: connect("exe_dev_json", ExeDevToken),
      fly: connect("fly_json", FlyToken),
    }),
  );
}
