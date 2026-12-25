import { Split } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { Icon } from "#/ui/Icon.ts";

import { withInlineCode } from "../markdown/withInlineCode.ts";

import type { Html } from "effect/ui/html";

import type { LibraryItem } from "@fleetfrog/protocol/library/libraryItem";

export function itemDecisions<M>(
  h: Html.H<M>,
  { decisions, shown }: Pick<LibraryItem, "decisions" | "shown">,
) {
  return h.section
    .key("decisions")
    .attr("aria-labelledby", "library-decisions")
    .class("rounded-xl border border-line bg-surface px-4 py-3.5")
    .children(
      h.h2
        .attr("id", "library-decisions")
        .class("pb-2 font-semibold")
        .children(decisions.length === 1 ? "Decision" : "Decisions"),
      h.ul.class("space-y-2.5").children(
        decisions.map(({ record, project, title, explanation, version }) =>
          h.li
            .key(record)
            .class("flex gap-2 wrap-anywhere")
            .children(
              Icon(h, Split, "mt-0.5 size-4"),
              h.div.class("min-w-0").children(
                h.a
                  .attrs({
                    href: AppRoute.Project.href({
                      params: { projectId: project },
                      search: { tab: "records", record },
                    }),
                    dir: "auto",
                  })
                  .class("font-medium hover:underline")
                  .children(withInlineCode(h, title)),
                explanation !== null &&
                  h.p
                    .attr("dir", "auto")
                    .class("line-clamp-3 text-ink-muted")
                    .children(withInlineCode(h, explanation)),
                version !== shown.version &&
                  h.p.class("text-[0.8125rem] text-ink-muted").children(`About version ${version}`),
              ),
            ),
        ),
      ),
    );
}
