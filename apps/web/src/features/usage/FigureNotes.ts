import { Info, TriangleAlert } from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { Menu } from "#/ui/Menu.ts";

import { explainUnpriced } from "./usageLabels.ts";

import type { Html } from "effect/ui/html";

import type { Amount } from "./usageView.ts";

export function FigureNotes<M>(
  h: Html.H<M>,
  options: {
    readonly cost: Amount;
    readonly coverage: string | null;
    readonly counting: string | null;
    readonly open: boolean;
    readonly onOpenChange: (open: boolean) => M;
  },
) {
  const { cost, coverage, counting, open, onOpenChange } = options;
  const incomplete = coverage !== null || counting !== null;
  const doubtful = incomplete || cost.unpriced > 0;

  const label = incomplete
    ? "Usage may be incomplete"
    : cost.unpriced > 0
      ? "Some tokens have no price"
      : "How cost is estimated";

  const notes = [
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
      triggerClass:
        "inline-flex min-h-8 items-center gap-1.5 rounded text-[0.8125rem] font-medium text-ink-muted hover:text-accent-text",
      trigger: [
        Icon(h, doubtful ? TriangleAlert : Info, doubtful ? "size-3.75 text-changes" : "size-3.75"),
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
