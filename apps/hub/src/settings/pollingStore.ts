import { Context, Layer } from "effect";

import {
  defaultPollingSettings,
  PollingSettings,
  type PollingPatch,
} from "@fleetfrog/protocol/domain/polling";

import { JsonColumn } from "../persistence/database.ts";
import { applyPatch } from "./applyPatch.ts";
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
      applyPatch<PollingSettings>,
    ),
  );
}
