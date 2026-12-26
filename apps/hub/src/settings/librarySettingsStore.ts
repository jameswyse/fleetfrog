import { Context, Layer, Schema, type Effect } from "effect";

import { defaultLibrarySettings, LibrarySettings } from "@fleetfrog/protocol/library/libraryItem";

import { JsonColumn } from "../persistence/database.ts";
import { storedSettings, type StoredSettings } from "./storedSettings.ts";

import type { RecordChange } from "./changeSettings.ts";

export function saveLibrarySettings<R, E = never>(
  store: StoredSettings<LibrarySettings, LibrarySettings>,
  settings: LibrarySettings,
  record: RecordChange<R>,
  check?: (current: LibrarySettings) => Effect.Effect<void, E>,
) {
  return store.update(
    settings,
    (applied) => record({ _tag: "LibrarySettingsChanged", ...applied }),
    check,
  );
}

const sameSettings = Schema.toEquivalence(LibrarySettings);

export class LibrarySettingsStore extends Context.Service<
  LibrarySettingsStore,
  StoredSettings<LibrarySettings, LibrarySettings>
>()("fleetfrog/LibrarySettingsStore") {
  static readonly layer = Layer.effect(this)(
    storedSettings(
      "library_json",
      JsonColumn(LibrarySettings),
      defaultLibrarySettings,
      (current, next: LibrarySettings) =>
        sameSettings(current, next) ? null : { next, applied: next },
    ),
  );
}
