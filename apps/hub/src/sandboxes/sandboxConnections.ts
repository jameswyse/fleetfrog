import { Context, Effect, Layer, Schema, SubscriptionRef } from "effect";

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

export const nothingRead: SandboxReadings = { reading: null, failure: null };

export interface SandboxConnection {
  readonly store: ConnectionStore<{ readonly key: string }>;
  readonly readings: SubscriptionRef.SubscriptionRef<SandboxReadings>;
}

const connect = (column: ConnectionColumn, key: Schema.Codec<string>) =>
  Effect.all({
    store: makeConnectionStore(column, Schema.Struct({ key })),
    readings: SubscriptionRef.make(nothingRead),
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
