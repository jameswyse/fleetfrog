import { Context, Layer, SubscriptionRef } from "effect";

import { sameSecret } from "../auth/sameSecret.ts";

import type { DateTime } from "effect";

import type { TailscaleNodeId } from "@fleetfrog/protocol/domain/tailscale";

import type { ConnectionFailure } from "../connections/connectionFailure.ts";
import type { ReadDevice } from "./tailscaleApi.ts";
import type { TailscaleSettings } from "./tailscaleStore.ts";

export interface TailscaleReading {
  readonly clientSecret: string;
  readonly devices: ReadonlyMap<TailscaleNodeId, ReadDevice>;
  readonly readAt: DateTime.Utc;
}

export interface Readings {
  readonly reading: TailscaleReading | null;
  readonly failure: ConnectionFailure | null;
}

const nothingRead: Readings = { reading: null, failure: null };

export function readingsFrom(settings: TailscaleSettings | null, earlier: Readings): Readings {
  return settings !== null &&
    earlier.reading !== null &&
    sameSecret(settings.clientSecret, earlier.reading.clientSecret)
    ? earlier
    : nothingRead;
}

export class TailscaleReadings extends Context.Service<
  TailscaleReadings,
  SubscriptionRef.SubscriptionRef<Readings>
>()("fleetfrog/TailscaleReadings") {
  static readonly layer = Layer.effect(this)(SubscriptionRef.make(nothingRead));
}

export function unwarnedFailure({ reading, failure }: Readings) {
  return failure !== null && (reading === null || failure.reason === "TokenRejected")
    ? failure.message
    : null;
}
