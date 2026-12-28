import { Equal } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command } from "effect/ui";

import { defaultGridColumns } from "@fleetfrog/protocol/domain/preferences";

import { shownColumns } from "../overview/columnOrder.ts";
import { saveView } from "../preferences/SavePreference.ts";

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
    : [Command.map(saveView(preferences, "gridColumns", columns), saved)];
}

export function shownMachines<T extends Machine>(machines: readonly T[], columns: GridColumns) {
  return shownColumns(
    machines.map((machine) => ({ column: machine.id, machine })),
    columns,
  ).map(({ machine }) => machine);
}

export function compactHeadings(labels: readonly string[]) {
  const headings = labels.map((label) => {
    const characters = Array.from(label);

    if (characters.length <= 4) {
      return label;
    }

    const words = label.split(/[\s._-]+/u).filter(Boolean);

    return words.length > 1
      ? words
          .slice(0, 4)
          .map((word) => Array.from(word)[0])
          .join("")
          .toUpperCase()
      : characters.slice(0, 3).join("");
  });

  const counts = Map.groupBy(headings, (name) => name.toLowerCase());

  return headings.map((name, index) =>
    !name || name.startsWith("#") || counts.get(name.toLowerCase())?.length !== 1
      ? `#${index + 1}`
      : name,
  );
}
