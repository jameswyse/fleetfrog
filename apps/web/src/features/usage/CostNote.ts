import { AppRoute } from "#/app/routes.ts";
import { forwardLink } from "#/ui/forwardLink.ts";

import { countingText, describeUnpriced, plusMeaning } from "./usageLabels.ts";
import { defaultGrouping } from "./usageView.ts";

import type { Html } from "effect/ui/html";

import type { RecentCosts } from "./recentCosts.ts";

export function CostNote<M>(
  h: Html.H<M>,
  {
    costs,
    failed,
    by,
  }: {
    readonly costs: RecentCosts | null;
    readonly failed: boolean;
    readonly by: "project" | "machine";
  },
) {
  return h.div
    .class("flex flex-wrap items-center gap-x-4 gap-y-1 text-[0.8125rem] text-ink-muted")
    .children(
      h.p
        .attr("role", "status")
        .class("min-w-0")
        .children(
          "Cost is for the last 30 days, in US dollars at API list prices.",
          costs !== null &&
            costs.unpriced > 0 &&
            ` ${describeUnpriced(costs.unpriced)} ${plusMeaning}`,
          failed
            ? " Unable to load the latest costs. FleetFrog will try again within a minute."
            : costs !== null && costs.uncounted > 0 && ` ${countingText(costs.uncounted)}`,
        ),
      forwardLink(
        h,
        AppRoute.Usage.href({ search: by === defaultGrouping ? {} : { by } }),
        "Open Usage",
      ),
    );
}
