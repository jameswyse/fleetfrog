import { Context, Layer, SubscriptionRef } from "effect";

import type { SandboxReading } from "@fleetfrog/protocol/domain/boat";

import type { ConnectionFailure } from "../connections/connectionFailure.ts";

export interface Readings {
  readonly reading: SandboxReading | null;
  readonly failure: ConnectionFailure | null;
}

export const nothingRead: Readings = { reading: null, failure: null };

export class BoatReadings extends Context.Service<
  BoatReadings,
  SubscriptionRef.SubscriptionRef<Readings>
>()("fleetfrog/BoatReadings") {
  static readonly layer = Layer.effect(this)(SubscriptionRef.make(nothingRead));
}
