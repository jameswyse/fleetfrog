import { Context, Layer } from "effect";

import {
  CleanupSettings,
  defaultCleanupSettings,
  updateIgnoredBranches,
  type CleanupChange,
} from "@fleetfrog/protocol/domain/cleanup";

import { JsonColumn } from "../persistence/database.ts";
import { storedSettings, type StoredSettings } from "./storedSettings.ts";

export class CleanupStore extends Context.Service<
  CleanupStore,
  StoredSettings<CleanupSettings, CleanupChange>
>()("fleetfrog/CleanupStore") {
  static readonly layer = Layer.effect(this)(
    storedSettings(
      "cleanup_json",
      JsonColumn(CleanupSettings),
      defaultCleanupSettings,
      (current, change: CleanupChange) => {
        const ignoredBranches = updateIgnoredBranches(current.ignoredBranches, change);

        return ignoredBranches === current.ignoredBranches
          ? null
          : { next: { ignoredBranches }, applied: change };
      },
    ),
  );
}
