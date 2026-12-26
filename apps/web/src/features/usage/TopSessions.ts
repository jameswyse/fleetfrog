import { AppRoute } from "#/app/routes.ts";
import { MachineLabel } from "#/ui/machineIcons/MachineLabel.ts";
import { sectionBody, titleHeading } from "#/ui/sectionBand.ts";

import { openedFrom } from "../projects/openedFrom.ts";
import { sessionTitle } from "../sessions/sessionsView.ts";
import { AmountFigure } from "./AmountFigure.ts";
import {
  agentName,
  amountFigure,
  amountText,
  groupName,
  GroupPicture,
  shareText,
  isMinimum,
} from "./usageLabels.ts";
import { amountOf, measuredAmount } from "./usageView.ts";

import type { Html } from "effect/ui/html";

import type { ProjectId } from "@fleetfrog/protocol/domain/history";
import type { UsageMeasure } from "@fleetfrog/protocol/domain/preferences";

import type { UsageNames } from "./usageLabels.ts";
import type { UsagePeriod } from "./usageView.ts";

const headings = {
  cost: "Sessions that cost the most",
  tokens: "Sessions with the most tokens",
} satisfies Record<UsageMeasure, string>;

function wholeFigure<M>(
  h: Html.H<M>,
  { wholeCost, ...item }: UsagePeriod["topSessions"]["cost"][number],
) {
  if (wholeCost === undefined) {
    return null;
  }

  const inPeriod = measuredAmount("cost", item);
  const whole = { value: wholeCost.known, unpriced: wholeCost.complete ? 0 : 1 };
  const figure = amountFigure("cost", whole, "compact");
  const partial = isMinimum(whole);

  return (
    (figure !== amountFigure("cost", inPeriod, "compact") || partial !== isMinimum(inPeriod)) &&
    h.span
      .key("whole")
      .children(
        partial && h.span.class("sr-only").children("At least "),
        figure,
        partial && h.span.attr("aria-hidden", "true").children("+"),
        " in all",
      )
  );
}

export function TopSessions<M>(
  h: Html.H<M>,
  options: {
    readonly period: UsagePeriod;
    readonly measure: UsageMeasure;
    readonly names: UsageNames;
    readonly project: typeof ProjectId.Type | null;
  },
) {
  const { period, measure, names, project: within } = options;
  const all = amountOf(measure, period.total).value;
  const heading = within === null ? h.h2 : h.h3;

  return h.section
    .attr("aria-labelledby", "top-sessions")
    .class("@container pt-2")
    .children(
      h.div
        .class(
          `${titleHeading} justify-between max-sm:px-3 @max-[44rem]:flex-col @max-[44rem]:items-start @max-[44rem]:py-1.5`,
        )
        .children(
          heading
            .attr("id", "top-sessions")
            .class("text-base font-semibold @max-[21rem]/page:text-sm")
            .children(headings[measure]),
          h.p
            .class("text-[0.8125rem] text-ink-muted")
            .children("Each one includes its subagents and earlier copies."),
        ),
      h.ol.class(`${sectionBody} divide-y divide-line`).children(
        period.topSessions[measure].map((item) => {
          const { session, project, machine, agent } = item;
          const amount = measuredAmount(measure, item);

          return h.li.key(session).children(
            h.a
              .attr(
                "href",
                AppRoute.Session.href({
                  params: { session },
                  search: { ...openedFrom(within), from: "usage" },
                }),
              )
              .class(
                "group grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 px-3 py-2.5 max-xs:grid-cols-1 hover:bg-surface-raised focus-visible:-outline-offset-2 sm:gap-x-3 sm:px-4 " +
                  (within === null ? "sm:grid-cols-[auto_minmax(0,1fr)_auto]" : ""),
              )
              .children(
                within === null &&
                  h.span
                    .attr("aria-hidden", "true")
                    .class("grid w-7 place-items-center text-ink-muted max-sm:hidden")
                    .children(GroupPicture(h, { key: session, by: "project", id: project, names })),
                h.span.class("grid min-w-0 gap-y-0.5").children(
                  h.span
                    .attr("dir", "auto")
                    .class(
                      "line-clamp-2 font-semibold wrap-anywhere max-xs:line-clamp-4 max-xs:wrap-break-word group-hover:text-accent-text sm:block sm:truncate",
                    )
                    .children(sessionTitle(item)),
                  h.span.class("truncate text-[0.8125rem] text-ink-muted").children(
                    within === null && `${groupName("project", project, names)} · `,
                    `${agentName(agent)} on `,
                    MachineLabel(h, {
                      key: session,
                      id: machine,
                      name: groupName("machine", machine, names),
                      machines: names.fleet?.machines ?? [],
                    }),
                  ),
                ),
                h.span
                  .class("grid gap-y-0.5 text-end tabular-nums max-xs:text-start")
                  .children(
                    h.span
                      .class("font-semibold")
                      .attr("title", amountText(measure, amount))
                      .children(AmountFigure(h, { measure, amount })),
                    h.span
                      .class(
                        "flex flex-col text-[0.8125rem] text-ink-muted sm:flex-row sm:justify-end sm:gap-x-4",
                      )
                      .children(
                        measure === "cost" && wholeFigure(h, item),
                        h.span.key("share").children(shareText(amount, all)),
                      ),
                  ),
              ),
          );
        }),
      ),
    );
}
