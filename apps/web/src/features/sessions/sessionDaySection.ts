import { CalendarDays } from "lucide";

import { Icon } from "#/ui/Icon.ts";

import { overviewCell, overviewGrids } from "../overview/OverviewTable.ts";
import { dayName } from "./sessionDates.ts";
import { sessionColumnWidths, sessionNameWidth, sessionTableColumns } from "./sessionRow.ts";
import { sessionBranch } from "./SessionTree.ts";

import type { Html } from "effect/ui/html";

import type { ListedSession } from "@fleetfrog/protocol/domain/history";

import type { Day } from "./sessionQueries.ts";

export function sessionDaySection<M>(
  h: Html.H<M>,
  { date, items }: { readonly date: string | null; readonly items: ReadonlyArray<ListedSession> },
  options: {
    readonly day: Day;
    readonly heading: "h2" | "h4";
    readonly complete: boolean;
    readonly branch: Omit<Parameters<typeof sessionBranch<M>>[2], "depth" | "date" | "zone">;
  },
) {
  const { day, heading, complete, branch } = options;
  const id = "sessions-" + (date ?? "undated");

  return h.section
    .key(id)
    .attr("aria-labelledby", id)
    .class("space-y-1.5")
    .children(
      h.div.class(overviewGrids.wideName + " items-center border-x border-transparent").children(
        h.div
          .class(overviewCell + sessionNameWidth + "col-span-6 flex min-h-9 items-center gap-2.5")
          .children(
            Icon(h, CalendarDays, "size-4.5 text-ink-muted"),
            h[heading]
              .attr("id", id)
              .class("flex min-w-0 items-baseline gap-2 text-base font-semibold")
              .children(
                date === null ? "Start time unknown" : dayName(date, day.today),
                complete &&
                  h.span
                    .class("text-sm font-normal text-ink-muted tabular-nums")
                    .children(String(items.length)),
              ),
          ),
        sessionTableColumns
          .filter(({ column }) => !branch.view.hiddenColumns.includes(column))
          .map(({ column, label }) =>
            h.span
              .key(column)
              .attr("aria-hidden", "true")
              .class(
                sessionColumnWidths[column] +
                  "hidden text-[0.8125rem] font-medium whitespace-nowrap text-ink-muted @machines:block",
              )
              .children(label),
          ),
      ),
      h.ul
        .class("overflow-hidden rounded-xl border border-line bg-surface")
        .children(
          items.map((item) =>
            sessionBranch(h, item, { ...branch, depth: 0, date, zone: day.zone }),
          ),
        ),
    );
}
