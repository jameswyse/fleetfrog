import { Archive } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { agentNames } from "#/ui/agentNames.ts";
import { Button } from "#/ui/Button.ts";
import { Icon } from "#/ui/Icon.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { reportedBy } from "#/ui/reportedBy.ts";

import { numbered } from "../../sessions/eventPlace.ts";
import { instant } from "../../sessions/sessionsView.ts";

import type { Html } from "effect/ui/html";

import type { LibraryItem } from "@fleetfrog/protocol/library/libraryItem";

import type { OpenedFrom } from "../../projects/openedFrom.ts";

const link = "font-medium underline underline-offset-2";

function archivedBy({ by, source, reportedOrigin }: NonNullable<LibraryItem["archived"]>) {
  if (!by) {
    return "By you";
  }

  if (source) {
    return `By ${agentNames[source.tool]}`;
  }

  if (reportedOrigin) {
    return `By ${reportedBy(reportedOrigin)}`;
  }

  return `By ${by.label ?? "an agent"}`;
}

export function archiveNotice<M>(
  h: Html.H<M>,
  options: {
    readonly archived: NonNullable<LibraryItem["archived"]>;
    readonly search: OpenedFrom;
    readonly restoring: boolean;
    readonly problem: string | null;
    readonly onRestore: M;
  },
) {
  const { archived, search, restoring, problem, onRestore } = options;
  const { at, reason, replacement, source } = archived;
  const archivedAt = instant(at);

  return h.div
    .key("archived")
    .class(
      "flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg bg-changes-soft px-4 py-2.5 text-changes",
    )
    .children(
      h.div.class("flex min-w-0 flex-1 basis-56 gap-2.5").children(
        Icon(h, Archive, "mt-0.5 size-4"),
        h.div.class("min-w-0 space-y-0.5 wrap-anywhere").children(
          h.p.children(
            h.strong.class("font-semibold").children("Archived."),
            replacement !== null && [
              " Replaced by ",
              h.a
                .attrs({
                  href: AppRoute.LibraryItem.href({
                    params: { item: replacement.item },
                    search,
                  }),
                  dir: "auto",
                })
                .class(link)
                .children(replacement.title),
              replacement.archived ? ", which is archived too." : ".",
            ],
            reason !== null && [" ", h.span.attr("dir", "auto").children(reason)],
          ),
          h.p.class("text-[0.8125rem]").children(
            h.bdi.children(archivedBy(archived)),
            source !== null && [
              " in ",
              h.a
                .attrs({
                  href: AppRoute.Session.href({
                    params: { session: source.session },
                    search: {
                      ...search,
                      from: "library",
                      at: source.from,
                      ...numbered(source.numbering),
                    },
                  }),
                  dir: "auto",
                })
                .class(link)
                .children(source.title ?? "Untitled session"),
            ],
            archivedAt !== null && [
              ", ",
              RelativeTime(h, { key: "archived", props: { at: archivedAt } }),
            ],
          ),
          h.p.attr("role", "alert").class("text-danger empty:hidden").children(problem),
        ),
      ),
      Button(h, {
        disabled: restoring,
        focusableWhenDisabled: true,
        onPress: onRestore,
      }).children("Restore"),
    );
}
