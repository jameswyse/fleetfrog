import { Array, DateTime, Order } from "effect";

import { agentNames } from "#/ui/agentNames.ts";
import { AgentIcon } from "#/ui/BrandIcon.ts";
import { plural } from "#/ui/plural.ts";
import { rowHighlight } from "#/ui/rowHighlight.ts";

import { describePastReset } from "./limitsView.ts";

import type { Html } from "effect/ui/html";

import type { AccountLimits, PastReset } from "@fleetfrog/protocol/domain/limits";

const shownAtFirst = 5;
const headingId = "past-resets";

const newestFirst = Order.flip(
  Order.mapInput(DateTime.Order, ({ reset }: { readonly reset: PastReset }) => reset.noticedAt),
);

export function PastResets<M>(
  h: Html.H<M>,
  accounts: ReadonlyArray<{ readonly account: AccountLimits; readonly place: string | null }>,
  { all, onToggle }: { readonly all: boolean; readonly onToggle: M },
) {
  const resets = Array.sort(
    accounts.flatMap(({ account, place }) =>
      account.pastResets.map((reset, index) => ({
        key: `${account.key}:${account.pastResets.length - index}`,
        tool: account.tool,
        place,
        reset,
      })),
    ),
    newestFirst,
  );

  if (resets.length === 0) {
    return null;
  }

  return h.section
    .attr("aria-labelledby", headingId)
    .class("mt-6")
    .children(
      h.h2
        .attr("id", headingId)
        .class("mb-2 text-lg font-semibold tracking-tight")
        .children("Recent resets"),
      h.div.class("rounded-xl border border-line bg-surface md:overflow-hidden").children(
        h.ul.class("tabular-nums md:grid md:grid-cols-[auto_auto_auto_1fr]").children(
          (all ? resets : resets.slice(0, shownAtFirst)).map(({ key, tool, place, reset }) => {
            const { day, timing, left } = describePastReset(reset);

            return h.li
              .key(key)
              .class(
                "flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-2 md:col-span-full md:grid md:grid-cols-subgrid md:gap-x-8 md:px-5 " +
                  rowHighlight,
              )
              .children(
                h.span
                  .class("flex flex-wrap items-center gap-x-2 font-medium")
                  .children(
                    AgentIcon(h, tool, "size-4"),
                    agentNames[tool],
                    place &&
                      h.bdi
                        .class("font-mono text-xs font-normal wrap-anywhere text-ink-muted")
                        .children(place),
                  ),
                h.div
                  .class(
                    "flex w-full flex-wrap justify-between gap-x-4 max-md:order-last md:contents",
                  )
                  .children(
                    h.span
                      .class("text-ink-muted")
                      .children(
                        left.flatMap((text, index) => [
                          index > 0 && " · ",
                          h.span.key(text).class("inline-block").children(text),
                        ]),
                      ),
                    timing && h.span.class("ms-auto text-end font-medium").children(timing),
                  ),
                h.span
                  .class("ms-auto text-end text-ink-muted md:col-start-4 md:ms-0 md:text-start")
                  .children(day),
              );
          }),
        ),
        resets.length > shownAtFirst &&
          h.button
            .attrs({ type: "button", "aria-expanded": all ? "true" : "false" })
            .on("click", onToggle)
            .class(
              "min-h-10 w-full border-t border-line px-4 text-start font-medium text-accent-text hover:underline md:px-5",
            )
            .children(all ? "Show fewer" : `Show all ${plural(resets.length, "reset")}`),
      ),
    );
}
