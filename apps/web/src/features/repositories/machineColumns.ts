import { Equal } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command } from "effect/ui";

import { defaultGridColumns } from "@fleetfrog/protocol/domain/preferences";

import { shownColumns } from "../overview/columnOrder.ts";
import { SavePreference } from "../preferences/SavePreference.ts";

import type { SaveState } from "#/ui/SaveState.ts";
import type { Machine } from "@fleetfrog/protocol/domain/fleet";
import type { GridColumns, Preferences } from "@fleetfrog/protocol/domain/preferences";

type Current = AsyncResult.AsyncResult<Preferences, unknown>;

export function savedColumns(preferences: Current) {
  return AsyncResult.isSuccess(preferences) ? preferences.value.gridColumns : defaultGridColumns;
}

export function saveColumns<M>(
  preferences: Current,
  columns: GridColumns,
  saved: (state: SaveState) => M,
) {
  return Equal.equals(columns, savedColumns(preferences))
    ? []
    : [Command.map(SavePreference.make({ patch: { gridColumns: columns } }), saved)];
}

export function shownMachines<T extends Machine>(machines: readonly T[], columns: GridColumns) {
  return shownColumns(
    machines.map((machine) => ({ column: machine.id, machine })),
    columns,
  ).map(({ machine }) => machine);
}
