import { Info, TriangleAlert } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { Icon } from "#/ui/Icon.ts";
import { Menu } from "#/ui/Menu.ts";
import { listedPrice } from "@fleetfrog/protocol/domain/modelPrices";

import { modelsAtSetPrices, unpricedModels } from "./modelPricing.ts";
import {
  compactNumber,
  countingText,
  describeCoverage,
  explainUnpriced,
  groupName,
  refreshFailureText,
} from "./usageLabels.ts";
import { amountOf } from "./usageView.ts";

import type { Html } from "effect/ui/html";

import type { SetPrices } from "@fleetfrog/protocol/domain/modelPrices";
import type { UsageGroup } from "@fleetfrog/protocol/domain/usage";

import type { UsagePeriod } from "./usageView.ts";

const list = new Intl.ListFormat(undefined, { type: "conjunction" });
const noNames = { snapshot: null, fleet: null };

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
    readonly models: ReadonlyArray<UsageGroup>;
    readonly prices: SetPrices;
    readonly admin: boolean;
    readonly open: boolean;
    readonly onOpenChange: (open: boolean) => M;
  },
) {
  const { period, outdated, models, prices, admin, open, onOpenChange } = options;
  const { total, uncounted, claudeUsageMayBeIncompleteBefore: before } = period;
  const cost = amountOf("cost", total);
  const coverage = before === null ? null : describeCoverage(before);
  const counting = uncounted > 0 ? countingText(uncounted) : null;
  const incomplete = coverage !== null || counting !== null;

  const doubt = describeDoubt({ outdated, incomplete, unpriced: cost.unpriced > 0 });
  const label = doubt ?? "How cost is estimated";

  const leftOut = unpricedModels(models);
  const set = modelsAtSetPrices(models, prices);
  const alsoListed = set.filter((model) => listedPrice(model) !== undefined);

  const settable =
    alsoListed.length > 0 ||
    leftOut.some(({ model }) => model !== null && listedPrice(model) === undefined);

  const notes = [
    outdated ? refreshFailureText : null,
    "Cost is in US dollars at API list prices, or prices an admin set.",
    set.length > 0 ? `An admin set the price of ${list.format(set)}.` : null,
    alsoListed.length > 0
      ? `FleetFrog has its own price for ${list.format(alsoListed)}, which isn’t used.`
      : null,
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
        doubt === null
          ? Icon(h, Info, "size-3.75")
          : Icon(h, TriangleAlert, "size-3.75 text-changes"),
        label,
      ],
      content: [
        h.div.class("space-y-2 p-2 text-[0.8125rem] leading-normal").children(
          notes.map((note) => h.p.key(note).children(note)),
          leftOut.length > 0 &&
            h.dl
              .key("unpriced")
              .attr("aria-label", "Tokens with no known price")
              .class("space-y-1 border-t border-line pt-2")
              .children(
                leftOut.map(({ model, tokens, partly }) =>
                  h.div
                    .key(model ?? "")
                    .class("flex justify-between gap-4")
                    .children(
                      h.dt
                        .class("min-w-0 wrap-anywhere")
                        .children(groupName("model", model, noNames), partly && " (some tokens)"),
                      h.dd.class("tabular-nums").children(compactNumber.format(tokens)),
                    ),
                ),
              ),
          admin &&
            settable &&
            h.a
              .key("prices")
              .attr("href", AppRoute.PriceSettings.href())
              .class("inline-block font-medium text-accent-text hover:underline")
              .children("Set prices"),
        ),
      ],
    }),
    h.p.attr("role", "status").class("sr-only").children(counting),
  );
}
