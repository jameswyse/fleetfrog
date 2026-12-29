import { Array, DateTime, Order } from "effect";

import { agentNames } from "#/ui/agentNames.ts";
import { AgentIcon } from "#/ui/BrandIcon.ts";
import { plural } from "#/ui/plural.ts";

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
    .class("mt-8")
    .children(
      h.h2
        .attr("id", headingId)
        .class("mb-3 text-lg font-semibold tracking-tight")
        .children("Recent resets"),
      h.div.class("overflow-hidden rounded-xl border border-line bg-surface").children(
        h.ul.class("grid tabular-nums sm:grid-cols-[auto_minmax(0,1fr)_auto_auto]").children(
          (all ? resets : resets.slice(0, shownAtFirst)).map(({ key, tool, place, reset }) => {
            const { day, timing, left } = describePastReset(reset);

            return h.li
              .key(key)
              .class(
                "col-span-full grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 border-t border-line px-4 py-3 wrap-anywhere first:border-t-0 sm:grid-cols-subgrid sm:gap-x-8 sm:px-5",
              )
              .children(
                h.span
                  .class("flex flex-wrap items-center gap-x-2 font-medium")
                  .children(
                    AgentIcon(h, tool, "size-4"),
                    agentNames[tool],
                    place &&
                      h.bdi.class("font-mono text-xs font-normal text-ink-muted").children(place),
                  ),
                h.span
                  .class(
                    `text-ink-muted max-sm:row-start-2 ${timing ? "" : "max-sm:col-span-full"}`,
                  )
                  .children(
                    left.flatMap((text, index) => [
                      index > 0 && " · ",
                      h.span.key(text).class("inline-block").children(text),
                    ]),
                  ),
                h.span
                  .class(
                    "text-end font-medium max-sm:row-start-2 max-sm:self-start max-sm:empty:hidden",
                  )
                  .children(timing),
                h.span
                  .class("text-end text-ink-muted max-sm:col-start-2 max-sm:row-start-1")
                  .children(day),
              );
          }),
        ),
        resets.length > shownAtFirst &&
          h.button
            .attrs({ type: "button", "aria-expanded": all ? "true" : "false" })
            .on("click", onToggle)
            .class(
              "min-h-10 w-full border-t border-line px-4 text-start font-medium text-accent-text hover:underline sm:px-5",
            )
            .children(all ? "Show fewer" : `Show all ${plural(resets.length, "reset")}`),
      ),
    );
}
