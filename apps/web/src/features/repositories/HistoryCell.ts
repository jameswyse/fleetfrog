import { CircleDashed } from "lucide";

import { agentNames } from "#/ui/agentNames.ts";
import { formatAge, speakAge } from "#/ui/formatRelativeTime.ts";
import { Icon } from "#/ui/Icon.ts";
import { plural } from "#/ui/plural.ts";

import { instant, sessionTitle } from "../sessions/sessionsView.ts";
import { amountText } from "../usage/usageLabels.ts";

import type { Html } from "effect/ui/html";

import type {
  RepositoryActivity,
  RepositoryUsage,
} from "@fleetfrog/protocol/domain/repositoryHistory";

import type { HistoryGrid } from "./repositoryHistory.ts";

export function HistoryCell<M>(
  h: Html.H<M>,
  grid: NonNullable<HistoryGrid>,
  cell: RepositoryActivity | RepositoryUsage | undefined,
  { missing }: { missing: boolean },
) {
  if (!cell) {
    return h.span.class("text-xs text-ink-muted").children(grid.empty);
  }

  const absent =
    missing &&
    h.span
      .class("inline-flex shrink-0 items-center")
      .attr("title", "No checkout on this machine")
      .children(
        Icon(h, CircleDashed, "size-3.5 text-ink-muted"),
        h.span.class("sr-only").children("No checkout on this machine. "),
      );

  if ("session" in cell) {
    const title = sessionTitle(cell);
    const at = instant(cell.activeAt);
    const old = at === null || grid.now - at.epochMilliseconds >= 7 * 86400000;

    return [
      h.span
        .attr("dir", "auto")
        .attr("title", title)
        .class(
          "block w-full truncate group-hover:underline " + (old ? "text-ink-muted" : "font-medium"),
        )
        .children(title),
      h.span
        .class("flex w-full items-center gap-1 whitespace-nowrap text-xs text-ink-muted")
        .children(
          absent,
          at === null
            ? "Unknown time"
            : h.time
                .attrs({
                  datetime: cell.activeAt ?? "",
                  title: new Date(at.epochMilliseconds).toLocaleString(),
                })
                .children(
                  h.span.attr("aria-hidden", "true").children(formatAge(at, grid.now)),
                  h.span.class("sr-only").children(speakAge(at, grid.now)),
                ),
          " · ",
          agentNames[cell.tool],
        ),
    ];
  }

  if (cell.sessions === 0) {
    return h.span
      .class("inline-flex items-center gap-1 text-xs text-ink-muted")
      .children(absent, "Counting…");
  }

  const cost = cell.cost ?? 0;

  return [
    h.span
      .class("flex w-full items-center gap-1.5 tabular-nums")
      .children(
        absent,
        h.span
          .class("font-medium")
          .children(amountText("cost", { value: cost, unpriced: cell.unpriced }, "whole")),
        h.span.class("truncate text-xs text-ink-muted").children(plural(cell.sessions, "session")),
      ),
    h.svg
      .attrs({ viewBox: "0 0 100 4", preserveAspectRatio: "none", "aria-hidden": "true" })
      .class("mt-1.5 h-1 w-full rounded-sm bg-line")
      .children(
        h.rect
          .attrs({
            width: String(cost > 0 ? Math.max(1, (100 * cost) / grid.largest) : 0),
            height: "4",
          })
          .class("fill-accent"),
      ),
  ];
}
