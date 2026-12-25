import { Info, TriangleAlert } from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { Menu, withinScreen } from "#/ui/Menu.ts";

import {
  countingText,
  describeCoverage,
  explainUnpriced,
  refreshFailureText,
} from "./usageLabels.ts";
import { amountOf } from "./usageView.ts";

import type { Html } from "effect/ui/html";

import type { UsagePeriod } from "./usageView.ts";

function describeDoubt({
  outdated,
  incomplete,
  unpriced,
}: {
  readonly outdated: boolean;
  readonly incomplete: boolean;
  readonly unpriced: boolean;
}) {
  if (outdated) {
    return "Usage may be out of date";
  }

  if (incomplete) {
    return "Usage may be incomplete";
  }

  return unpriced ? "Some tokens have no price" : null;
}

export function FigureNotes<M>(
  h: Html.H<M>,
  options: {
    readonly period: UsagePeriod;
    readonly outdated: boolean;
    readonly open: boolean;
    readonly onOpenChange: (open: boolean) => M;
  },
) {
  const { period, outdated, open, onOpenChange } = options;
  const { total, uncounted, claudeUsageMayBeIncompleteBefore: before } = period;
  const cost = amountOf("cost", total);
  const coverage = before === null ? null : describeCoverage(before);
  const counting = uncounted > 0 ? countingText(uncounted) : null;
  const incomplete = coverage !== null || counting !== null;

  const doubt = describeDoubt({ outdated, incomplete, unpriced: cost.unpriced > 0 });
  const label = doubt ?? "How cost is estimated";

  const notes = [
    outdated ? refreshFailureText : null,
    "Cost is in US dollars at API list prices.",
    cost.unpriced > 0 ? explainUnpriced(cost) : null,
    coverage,
    counting,
  ].filter((note) => note !== null);

  return h.div.children(
    Menu(h, {
      key: "figures",
      label,
      open,
      onOpenChange,
      align: "start",
      minWidthClass: withinScreen,
      triggerClass:
        "inline-flex min-h-8 items-center gap-1.5 rounded text-[0.8125rem] font-medium text-ink-muted hover:text-accent-text",
      trigger: [
        doubt === null
          ? Icon(h, Info, "size-3.75")
          : Icon(h, TriangleAlert, "size-3.75 text-changes"),
        label,
      ],
      content: [
        h.div
          .class("space-y-2 p-2 text-[0.8125rem] leading-normal")
          .children(notes.map((note) => h.p.key(note).children(note))),
      ],
    }),
    h.p.attr("role", "status").class("sr-only").children(counting),
  );
}
