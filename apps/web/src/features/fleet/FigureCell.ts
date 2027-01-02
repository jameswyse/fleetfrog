import { Pause } from "lucide";

import { Icon } from "#/ui/Icon.ts";

import { overviewCell } from "../overview/OverviewTable.ts";
import { currentValues } from "./fleetView.ts";
import { currentLink } from "./networkLink.ts";
import { missingReading, notUpdating, unreadNote } from "./ReadingCell.ts";
import { networkDirections, readingIcons, readingLabels } from "./readingLabels.ts";
import { readingFormat } from "./readingScale.ts";
import { formatSpeed } from "./systemFormat.ts";

import type { Html } from "effect/ui/html";

import type { Machine } from "@fleetfrog/protocol/domain/fleet";

function networkFigures<M>(h: Html.H<M>, speeds: ReadonlyArray<number>, compact: boolean) {
  return h.span
    .class(
      "flex min-w-0 flex-wrap gap-x-3 leading-snug @max-machines:justify-end @max-[23rem]:flex-col @machines:flex-col " +
        (compact ? "@machines:leading-tight" : ""),
    )
    .children(
      networkDirections.map(({ name, arrow }, line) =>
        h.span
          .key(name)
          .class("flex items-center gap-1 font-medium whitespace-nowrap")
          .children(
            Icon(h, arrow, "size-3.25 shrink-0 text-ink-muted"),
            formatSpeed(speeds[line] ?? 0),
          ),
      ),
    );
}

type FigureOptions = {
  readonly stored: Machine;
  readonly fahrenheit: boolean;
  readonly machine: Machine;
  readonly reading: "network" | "temperature";
  readonly compact: boolean;
  readonly stopped: boolean;
};

function figures<M>(h: Html.H<M>, options: FigureOptions) {
  const { stored, machine, reading, compact, stopped } = options;
  const format = readingFormat(reading, options);
  const values = currentValues(machine, reading);
  const [value] = values;
  const storedValues = currentValues(stored, reading);

  if (value === undefined) {
    return [missingReading(h, unreadNote(machine))];
  }

  return [
    h.span
      .class("sr-only")
      .children(
        (storedValues.length === 0 ? "no reading" : format.describe(storedValues)) +
          (stopped ? `, ${notUpdating.toLowerCase()}` : ""),
      ),
    stopped && Icon(h, Pause, "size-3.5 shrink-0"),
    h.span
      .attr("aria-hidden", "true")
      .class("min-w-0 self-baseline")
      .children(
        reading === "network"
          ? networkFigures(h, values, compact)
          : h.span.class("font-semibold @machines:text-[0.9375rem]").children(format.value(value)),
      ),
  ];
}

export function FigureCell<M>(h: Html.H<M>, options: FigureOptions) {
  const { machine, reading, stopped } = options;
  const link = reading === "network" ? currentLink(machine) : null;

  return h.span
    .key(reading)
    .class(
      overviewCell +
        "flex items-baseline justify-between gap-x-2 tabular-nums @machines:block " +
        (reading === "network" ? "col-span-4" : "col-span-2 flex-wrap"),
    )
    .children(
      h.span
        .class("self-center text-ink-muted @md:hidden")
        .children(Icon(h, readingIcons[reading], "size-3.75")),
      h.span
        .class("text-ink-muted @max-md:sr-only @machines:sr-only")
        .children(readingLabels[reading] + " "),
      h.span.class("flex min-w-0 items-center gap-1 " + (stopped ? "text-ink-muted" : "")).children(
        link !== null &&
          h.span
            .attr("title", link.description)
            .class("me-1 text-ink-muted")
            .children(
              Icon(h, link.icon, "size-4"),
              h.span.class("sr-only").children(`${link.description}, `),
            ),
        figures(h, options),
      ),
    );
}
