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

export function machineHeadings(labels: readonly string[]) {
  const headings = labels.map((label) => {
    const characters = Array.from(label);

    if (characters.length <= 5) {
      return label;
    }

    const words = label.split(/[\s._-]+/u).filter(Boolean);

    const number = words.at(-1);

    if (words.length === 2 && number && /^\d{1,3}$/u.test(number)) {
      return (characters[0] ?? "").toUpperCase() + number;
    }

    return words.length > 1
      ? words
          .slice(0, 4)
          .map((word) => Array.from(word)[0])
          .join("")
          .toUpperCase()
      : characters.slice(0, 3).join("");
  });

  const counts = Map.groupBy(headings, (name) => name.toLowerCase());
  const names = Map.groupBy(labels, (name) => name.toLowerCase());

  return labels.map((full, index) => {
    const name = headings[index] ?? "";
    const duplicate = names.get(full.toLowerCase())?.length !== 1;

    if (name && !duplicate && (name === full || counts.get(name.toLowerCase())?.length === 1)) {
      return { full, short: name };
    }

    let number = `#${index + 1}`;

    while (counts.has(number)) {
      number = "#" + number;
    }

    return { full: duplicate ? `${full} ${number}` : full, short: number };
  });
}
