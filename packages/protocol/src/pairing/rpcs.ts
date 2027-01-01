import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";

import { MachineId, ReportedMachineInfo } from "../domain/machine.ts";
import { MachineFeatures } from "../domain/machineFeature.ts";
import { ReportedList, ReportedText } from "../domain/reported.ts";
import { StorageUnavailable } from "../domain/storageUnavailable.ts";

export class InvalidPairingCode extends Schema.TaggedError<
  InvalidPairingCode,
  { readonly brand: unique symbol }
>()("InvalidPairingCode", {}) {}

export class PairingRpcs extends RpcGroup.make(
  Rpc.make("Pair", {
    payload: {
      code: Schema.String,
      info: ReportedMachineInfo,
      suggestedRoots: ReportedList(ReportedText),
    },
    success: Schema.Struct({
      machineId: MachineId,
      token: Schema.String,
      features: Schema.optionalKey(MachineFeatures),
    }),
    error: Schema.Union([InvalidPairingCode, StorageUnavailable]),
  }),
) {}
