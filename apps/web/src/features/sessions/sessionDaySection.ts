import { CalendarDays } from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { sectionBody, sectionHeading } from "#/ui/sectionBand.ts";

import { shownColumns } from "../overview/columnOrder.ts";
import { overviewCell, overviewGrids } from "../overview/OverviewTable.ts";
import { dayName } from "./sessionDates.ts";
import { sessionColumnWidths, sessionNameWidth, sessionTableColumns } from "./sessionRow.ts";
import { sessionBranch } from "./SessionTree.ts";

import type { Html } from "effect/ui/html";

import type { ListedSession } from "@fleetfrog/protocol/domain/history";

import type { Day } from "./sessionQueries.ts";

const nameAndPaddingRem = 17;
const gapRem = 1;
const tableBreakpointRem = 49;

export function sessionDaySection<M>(
  h: Html.H<M>,
  { date, items }: { readonly date: string | null; readonly items: ReadonlyArray<ListedSession> },
  options: {
    readonly day: Day;
    readonly heading: "h2" | "h3";
    readonly complete: boolean;
    readonly branch: Omit<Parameters<typeof sessionBranch<M>>[2], "depth" | "date" | "zone">;
  },
) {
  const { day, heading, complete, branch } = options;
  const id = "sessions-" + (date ?? "undated");

  const columns = shownColumns(sessionTableColumns, branch.view);

  const tableRem = columns.reduce(
    (width, { minimumRem }) => width + minimumRem + gapRem,
    nameAndPaddingRem,
  );

  const extraRem = Math.max(0, tableRem - tableBreakpointRem);

  const title = h[heading]
    .attr("id", id)
    .class("flex min-w-0 flex-wrap items-baseline gap-x-2 text-base font-semibold")
    .children(
      date === null ? "Time unknown" : dayName(date, day.today),
      complete &&
        h.span
          .class("text-sm font-normal text-ink-muted tabular-nums")
          .children(String(items.length)),
    );

  return h.section
    .key(id)
    .attr("aria-labelledby", id)
    .style({ "--table-inset": `${extraRem}rem` })
    .class("@container @machines/list:pe-(--table-inset) @machines/list:*:-me-(--table-inset)")
    .children(
      h.div.class(`${overviewGrids.wideName} ${sectionHeading}`).children(
        h.div
          .class(
            overviewCell +
              sessionNameWidth +
              "col-span-6 flex min-h-9 flex-wrap items-center gap-2.5",
          )
          .children(Icon(h, CalendarDays, "size-4.5 text-ink-muted @max-[13rem]:hidden"), title),
        columns.map(({ column, label }) =>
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
        .class(sectionBody)
        .children(
          items.map((item) =>
            sessionBranch(h, item, { ...branch, depth: 0, date, zone: day.zone }),
          ),
        ),
    );
}
