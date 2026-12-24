import { Chip } from "#/ui/Chip.ts";
import { plural } from "#/ui/plural.ts";
import { branchStanding } from "@fleetfrog/protocol/domain/branchStanding";

import type { Html } from "effect/ui/html";

import type { LocalBranch, MergedPullRequest, Upstream } from "@fleetfrog/protocol/domain/checkout";

function Glyph<M>(
  h: Html.H<M>,
  {
    className,
    symbol,
    meaning,
  }: {
    readonly className: string;
    readonly symbol: string;
    readonly meaning: string;
  },
) {
  return h.span
    .class(className)
    .attr("title", meaning)
    .children(
      h.span.attr("aria-hidden", "true").children(symbol),
      h.span.class("sr-only").children(meaning),
    );
}

export function SyncGlyphs<M>(
  h: Html.H<M>,
  { ahead, behind }: { readonly ahead: number; readonly behind: number },
) {
  return [
    ahead > 0 &&
      Glyph(h, {
        className: "text-sync",
        symbol: `↑${ahead}`,
        meaning: `${plural(ahead, "commit")} to push`,
      }),
    ahead > 0 && behind > 0 && " ",
    behind > 0 &&
      Glyph(h, {
        className: "text-sync",
        symbol: `↓${behind}`,
        meaning: `${plural(behind, "commit")} to pull`,
      }),
  ];
}

export function UpstreamState<M>(
  h: Html.H<M>,
  { upstream }: { readonly upstream: Upstream | null },
) {
  if (upstream === null) {
    return Chip(h, "neutral").children("No upstream");
  }

  if (upstream.gone) {
    return Chip(h, "changes").children("Remote deleted");
  }

  if (upstream.ahead + upstream.behind === 0) {
    return Glyph(h, {
      className: "text-xs text-clean",
      symbol: "✓",
      meaning: `Up to date with ${upstream.name}`,
    });
  }

  return h.span
    .class("flex gap-1.5 text-xs font-medium tabular-nums")
    .children(SyncGlyphs(h, { ahead: upstream.ahead, behind: upstream.behind }));
}

export function BranchState<M>(
  h: Html.H<M>,
  {
    branch,
    merged,
  }: {
    readonly branch: LocalBranch;
    readonly merged: ReadonlyArray<MergedPullRequest>;
  },
) {
  const standing =
    branch.tip === null ? null : branchStanding({ ...branch, tip: branch.tip }, merged);

  if (standing?._tag === "Merged") {
    return Chip(h, "clean").children("Merged");
  }

  if (standing?._tag === "MergedPullRequest") {
    return Chip(h, "clean").children(`Merged #${standing.pullRequest.number}`);
  }

  if (standing?._tag === "LocalOnly" && standing.commits > 0) {
    return Chip(h, "changes").children(`${standing.commits} unpushed`);
  }

  return UpstreamState(h, { upstream: branch.upstream });
}
