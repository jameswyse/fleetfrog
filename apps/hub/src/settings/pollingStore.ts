import { Context, Layer, Struct } from "effect";

import {
  defaultPollingSettings,
  PollingSettings,
  type PollingPatch,
} from "@fleetfrog/protocol/domain/polling";

import { JsonColumn } from "../persistence/database.ts";
import { storedSettings, type StoredSettings } from "./storedSettings.ts";

export class PollingStore extends Context.Service<
  PollingStore,
  StoredSettings<PollingSettings, PollingPatch>
>()("fleetfrog/PollingStore") {
  static readonly layer = Layer.effect(this)(
    storedSettings(
      "polling_json",
      JsonColumn(PollingSettings),
      defaultPollingSettings,
      (current, patch: PollingPatch) => {
        const changed = Struct.keys(patch).filter((key) => patch[key] !== current[key]);

        return changed.length === 0
          ? null
          : { next: { ...current, ...patch }, applied: Struct.pick(patch, changed) };
      },
    ),
  );
}
