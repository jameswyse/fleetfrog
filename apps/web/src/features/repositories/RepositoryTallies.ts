import { GitBranch } from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { plural } from "#/ui/plural.ts";

import type { Html } from "effect/ui/html";

import type { RepositoryTotals } from "@fleetfrog/protocol/domain/repositoryTotals";

function tally<M>(
  h: Html.H<M>,
  { count, symbol, label, tone }: { count: number; symbol: string; label: string; tone: string },
) {
  return (
    count > 0 &&
    h.span
      .key(label)
      .attr("title", `${plural(count, "repository", "repositories")} ${label}`)
      .class("whitespace-nowrap " + tone)
      .children(
        h.span.attr("aria-hidden", "true").children(symbol),
        String(count),
        h.span.class("sr-only").children(` ${label} `),
      )
  );
}

export function RepositoryTallies<M>(
  h: Html.H<M>,
  { total, cloned, problems, uncommitted, toPush, toPull }: RepositoryTotals,
  className: string,
) {
  const states =
    "with conflicts, Git operations, missing branches, unavailable folders or unreadable checkouts";

  const clean = problems + uncommitted + toPush + toPull === 0;

  return h.span
    .key("repositories")
    .class(className)
    .children(
      h.span
        .class("flex items-center gap-1.5 font-medium whitespace-nowrap @min-[68rem]:gap-2.5")
        .children(
          total === 0
            ? h.span.class("font-normal text-ink-muted").children("No repos")
            : plural(total, "repo"),
          problems > 0 &&
            h.span
              .attr("title", `${plural(problems, "repository", "repositories")} ${states}`)
              .class("inline-flex items-center gap-1 text-ink-muted")
              .children(
                Icon(h, GitBranch, "size-3.5"),
                String(problems),
                h.span.class("sr-only").children(` ${states} `),
              ),
        ),
      total > 0 &&
        h.span
          .class(
            "flex items-center gap-x-3 max-xs:gap-x-1 truncate text-[0.8125rem] leading-snug @machines:leading-4 font-medium",
          )
          .children(
            cloned === 0
              ? h.span.class("text-ink-muted").children("Not cloned")
              : clean && h.span.class("text-clean").children("✓ Clean"),
            tally(h, {
              count: uncommitted,
              symbol: "● ",
              label: "with uncommitted changes",
              tone: "text-ink-muted",
            }),
            tally(h, { count: toPush, symbol: "↑", label: "to push", tone: "text-sync" }),
            tally(h, { count: toPull, symbol: "↓", label: "to pull", tone: "text-sync" }),
          ),
    );
}
