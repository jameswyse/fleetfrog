import { plural } from "#/ui/plural.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { CellProblem, CellSummary } from "./cellSummary.ts";

export const problemWords = {
  Unavailable: "Drive unavailable",
  Unreadable: "A checkout couldn't be read",
  Conflicts: "Merge conflicts",
  Operation: "A Git operation is in progress",
  UpstreamGone: "The upstream branch was deleted without a merge",
} satisfies Record<CellProblem, string>;

export const problemTones = {
  Unavailable: "text-changes",
  Unreadable: "text-danger",
  Conflicts: "text-danger",
  Operation: "text-danger",
  UpstreamGone: "text-changes",
} satisfies Record<CellProblem, string>;

export function Glyph<M>(
  h: Html.H<M>,
  { className, symbol, meaning }: { className: string; symbol: string; meaning: string },
) {
  return h.span
    .class(className)
    .attr("title", meaning)
    .children(
      h.span.attr("aria-hidden", "true").children(symbol),
      h.span.class("sr-only").children(meaning),
    );
}

export function CellState<M>(h: Html.H<M>, cell: CellSummary) {
  const glyphs = [
    cell.problem !== null &&
      Glyph(h, {
        className: problemTones[cell.problem],
        symbol: "!",
        meaning: problemWords[cell.problem],
      }),
    cell.changes > 0 &&
      Glyph(h, {
        className: "text-changes",
        symbol: `●${cell.changes}`,
        meaning: plural(cell.changes, "changed file"),
      }),
    cell.ahead > 0 &&
      Glyph(h, {
        className: "text-sync",
        symbol: `↑${cell.ahead}`,
        meaning: `${plural(cell.ahead, "commit")} to push`,
      }),
    cell.behind > 0 &&
      Glyph(h, {
        className: "text-sync",
        symbol: `↓${cell.behind}`,
        meaning: `${plural(cell.behind, "commit")} to pull`,
      }),
    cell.remoteMoved &&
      cell.behind === 0 &&
      Glyph(h, {
        className: "text-sync",
        symbol: "↓",
        meaning: "New commits on GitHub, not fetched yet",
      }),
  ];

  return glyphs.some(Boolean)
    ? glyphs
    : Glyph(h, { className: "text-clean", symbol: "✓", meaning: "Clean and up to date" });
}

function describeHoldings(cell: CellSummary) {
  return [
    cell.branches > 1 && plural(cell.branches, "branch", "branches"),
    cell.worktrees > 0 && plural(cell.worktrees, "worktree"),
    cell.clones > 1 && plural(cell.clones, "clone"),
    cell.stashes > 0 && plural(cell.stashes, "stash", "stashes"),
    cell.pullRequests > 0 && plural(cell.pullRequests, "pull request"),
  ]
    .filter((part) => part !== false)
    .join(" · ");
}

export function CellContent<M>(
  h: Html.H<M>,
  {
    cell,
    activity,
    align,
  }: {
    cell: CellSummary;
    activity: View.Content<M> | null;
    align: "Start" | "Center";
  },
) {
  const unavailable = cell.entries.find(({ checkout }) => checkout.unavailable)?.checkout;
  const holdings = describeHoldings(cell);
  const branch = cell.branch ?? "Unreadable";

  return [
    h.span
      .class(
        `flex min-w-0 items-baseline gap-2 max-xs:flex-wrap ${align === "Center" ? "justify-center" : ""}`,
      )
      .children(
        h.span
          .class(
            `min-w-0 truncate font-mono text-[0.8125rem] ${cell.offDefault ? "font-medium text-ink" : "text-ink-muted"}`,
          )
          .attr("title", cell.offDefault ? `${branch}, not the default branch` : branch)
          .children(branch),
        cell.offDefault && h.span.class("sr-only").children(", not the default branch,"),
        h.span
          .class("flex shrink-0 items-baseline gap-1.5 text-xs font-medium tabular-nums")
          .children(CellState(h, cell)),
      ),
    unavailable
      ? h.span.class("mt-0.5 block text-xs text-changes").children(
          "Drive unavailable · ",
          RelativeTime(h, {
            key: unavailable.path,
            props: { at: unavailable.scannedAt },
          }),
        )
      : (activity ??
        (holdings !== "" &&
          h.span
            .class("mt-0.5 block truncate text-xs text-ink-muted")
            .attr("title", holdings)
            .children(holdings))),
  ];
}
