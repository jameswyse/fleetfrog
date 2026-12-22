import { Context, Layer } from "effect";

import { defaultLibrarySettings, LibrarySettings } from "@fleetfrog/protocol/library/libraryItem";

import { JsonColumn } from "../persistence/database.ts";
import { storedSettings, type StoredSettings } from "./storedSettings.ts";

export class LibrarySettingsStore extends Context.Service<
  LibrarySettingsStore,
  StoredSettings<LibrarySettings, LibrarySettings>
>()("fleetfrog/LibrarySettingsStore") {
  static readonly layer = Layer.effect(this)(
    storedSettings(
      "library_json",
      JsonColumn(LibrarySettings),
      defaultLibrarySettings,
      (_current, next: LibrarySettings) => ({ next, applied: next }),
    ),
  );
}
