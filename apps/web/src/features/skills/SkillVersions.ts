import { AppRoute } from "#/app/routes.ts";
import { plural } from "#/ui/plural.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";

import { emptyPanel } from "../overview/overviewFeedback.ts";
import { card, secondaryLink, versionName } from "./skillLabels.ts";

import type { Html } from "effect/ui/html";

import type { SkillSet, SkillVersion } from "@fleetfrog/protocol/skills/skillSet";

const shownNames = 4;

export function changedNames({ changed }: SkillVersion) {
  if (changed.length === 0) {
    return "No changes";
  }

  const rest = changed.length - shownNames;

  return rest > 1
    ? `${changed.slice(0, shownNames).join(", ")} and ${rest} more`
    : changed.join(", ");
}

export const versionNote = ({ restoredFrom, requestedBy }: SkillVersion) =>
  [
    restoredFrom !== null && `Published again from ${versionName(restoredFrom)}`,
    requestedBy !== null && `Prepared by ${requestedBy}`,
  ]
    .filter((note) => note !== false)
    .join(" · ");

export function skillVersions<M>(h: Html.H<M>, { published, versions }: SkillSet) {
  if (versions.length === 0) {
    return h.div
      .class(emptyPanel)
      .children(
        h.h2.class("font-medium text-ink").children("Nothing is published yet"),
        h.p.children("Each time you publish, the whole set is kept here as a version."),
        h.a.attr("href", AppRoute.SkillsDraft.href()).class(secondaryLink).children("View draft"),
      );
  }

  return card(h)
    .attr("aria-label", "Versions")
    .children(
      h.div
        .class("section-heading flex min-h-10.5 items-center gap-2 px-4 text-sm font-semibold")
        .children(
          h.h2.children("Versions"),
          h.span
            .class("text-xs font-medium text-ink-muted tabular-nums")
            .children(String(versions.length)),
        ),
      h.ul.children(
        versions.map((version) =>
          h.li
            .key(String(version.number))
            .class("border-t border-line")
            .children(
              h.a
                .attr("href", AppRoute.SkillsVersion.href({ params: { version: version.number } }))
                .class(
                  "grid min-h-14 grid-cols-[4.5rem_minmax(0,1fr)_auto] items-center gap-x-4 px-4 py-2 hover:bg-surface-raised focus-visible:-outline-offset-2",
                )
                .children(
                  h.span
                    .class("font-semibold tabular-nums")
                    .children(
                      versionName(version.number),
                      " ",
                      version.number === published?.number &&
                        h.span
                          .class(
                            "ms-2 rounded-md bg-accent-soft px-1.5 py-0.5 text-xs font-medium text-accent-text",
                          )
                          .children("Current"),
                    ),
                  h.span
                    .class("min-w-0")
                    .children(
                      h.span
                        .attr("dir", "ltr")
                        .class("block truncate")
                        .children(changedNames(version)),
                      h.span
                        .class("block text-[0.8125rem] wrap-anywhere text-ink-muted")
                        .children(
                          [plural(version.changed.length, "change"), versionNote(version)]
                            .filter((note) => note !== "")
                            .join(" · "),
                        ),
                    ),
                  h.span.class("text-[0.8125rem] whitespace-nowrap text-ink-muted").children(
                    RelativeTime(h, {
                      key: String(version.number),
                      props: { at: version.publishedAt },
                    }),
                  ),
                ),
            ),
        ),
      ),
    );
}
