import { Context, Layer } from "effect";

import {
  AutomationSettings,
  defaultAutomationSettings,
  type AutomationPatch,
} from "@fleetfrog/protocol/domain/automation";

import { JsonColumn } from "../persistence/database.ts";
import { applyPatch } from "./applyPatch.ts";
import { storedSettings, type StoredSettings } from "./storedSettings.ts";

export class AutomationStore extends Context.Service<
  AutomationStore,
  StoredSettings<AutomationSettings, AutomationPatch>
>()("fleetfrog/AutomationStore") {
  static readonly layer = Layer.effect(this)(
    storedSettings(
      "automation_json",
      JsonColumn(AutomationSettings),
      defaultAutomationSettings,
      applyPatch<AutomationSettings>,
    ),
  );
}
