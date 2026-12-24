import { Context, Layer, Schema } from "effect";

import { BoatKey } from "@fleetfrog/protocol/domain/boat";

import { makeConnectionStore } from "../connections/connectionStore.ts";

import type { ConnectionStore } from "../connections/connectionStore.ts";

const BoatConnection = Schema.Struct({ key: BoatKey });
export type BoatConnection = typeof BoatConnection.Type;

export class BoatStore extends Context.Service<BoatStore, ConnectionStore<BoatConnection>>()(
  "fleetfrog/BoatStore",
) {
  static readonly layer = Layer.effect(this)(makeConnectionStore("boat_json", BoatConnection));
}
