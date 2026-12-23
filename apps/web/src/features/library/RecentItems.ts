import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component } from "effect/ui";
import { Html } from "effect/ui/html";
import { ChevronRight } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { loadedValue } from "#/rpc/keepLoaded.ts";
import { forwardLink } from "#/ui/forwardLink.ts";
import { Icon } from "#/ui/Icon.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { ProjectId } from "@fleetfrog/protocol/domain/history";

import { failureOf } from "../sessions/sessionFailure.ts";
import { noText } from "../sessions/sessionList.ts";
import { instant } from "../sessions/sessionsView.ts";
import { describeFailure } from "./libraryFailure.ts";
import { missingNote, versionLabel } from "./libraryLabels.ts";
import { newestFirst } from "./libraryListing.ts";
import { rowPicture } from "./libraryPicture.ts";
import { ListItems, ReadStatus } from "./libraryQueries.ts";
import { kinds } from "./libraryTypes.ts";

import type { LibraryListing } from "@fleetfrog/protocol/library/libraryItem";

const mostShown = 5;

function recentRow(
  h: Html.H<never>,
  item: LibraryListing,
  { project, available }: { readonly project: typeof ProjectId.Type; readonly available: boolean },
) {
  const saved = instant(item.savedAt);

  return h.li.key(item.item).children(
    h.a
      .attr("href", AppRoute.LibraryItem.href({ params: { item: item.item }, search: { project } }))
      .class(
        "group flex items-center gap-3.5 px-4 py-3 hover:bg-surface-raised focus-visible:-outline-offset-2 sm:px-5",
      )
      .children(
        rowPicture(h, item, { available, compact: false }),
        h.span
          .class("min-w-0 flex-1 sm:flex sm:items-center sm:gap-3.5")
          .children(
            h.span
              .class("block min-w-0 flex-1")
              .children(
                h.span
                  .attr("dir", "auto")
                  .class(
                    "block font-semibold group-hover:text-accent-text max-sm:line-clamp-2 max-sm:wrap-anywhere sm:truncate",
                  )
                  .children(item.title),
                h.span
                  .class("block text-[13px] text-ink-muted sm:truncate")
                  .children(
                    `${kinds[item.kind].name} · ${versionLabel(item.version)}`,
                    item.filesMissing && [" · ", missingNote(h)],
                  ),
              ),
            saved !== null &&
              h.span
                .class("block shrink-0 text-[13px] text-ink-muted tabular-nums")
                .children(
                  h.span.class("sr-only").children("Saved "),
                  RelativeTime(h, { key: item.item, props: { at: saved } }),
                ),
          ),
        Icon(h, ChevronRight, "size-4 shrink-0 text-ink-muted rtl:-scale-x-100 max-sm:hidden"),
      ),
  );
}

export const RecentItems = Html.component({
  name: "RecentItems",
  props: Schema.Struct({ owner: Schema.String, project: ProjectId }),
  model: Schema.Null,
  message: Schema.Never,
  queries: {
    items: {
      query: ListItems,
      args: ({ props: { owner, project } }) => ({
        owner,
        text: noText,
        filter: { projects: [project] as const },
        sort: newestFirst,
      }),
    },
    status: { query: ReadStatus, args: ({ props: { owner } }) => ({ owner }) },
  },
})
  .make({
    init: () => null,
    update: () => null,
    view: (h) => {
      const { project } = h.props;
      const { items: listed, status } = h.queries;
      const items = loadedValue(listed)?.items.slice(0, mostShown) ?? null;
      const available = (loadedValue(status)?.unavailable ?? null) === null;
      const failure = failureOf(listed);

      return h.section
        .attr("aria-busy", AsyncResult.isInitial(listed) ? "true" : "false")
        .class(
          "peer/items space-y-2 text-sm peer-aria-busy/problems:hidden peer-aria-busy/records:hidden aria-busy:invisible [&_a]:scroll-mt-48 lg:[&_a]:scroll-mt-20",
        )
        .children(
          h.div
            .class("flex min-h-9 items-center")
            .children(
              h.h3.class("font-semibold").children("Library"),
              forwardLink(
                h,
                AppRoute.Library.href({ search: { projects: [project] } }),
                "Browse Library",
              ),
            ),
          items !== null &&
            items.length > 0 &&
            h.ul
              .class(
                "divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface",
              )
              .children(items.map((item) => recentRow(h, item, { project, available }))),
          items?.length === 0 &&
            h.p
              .class("rounded-xl border border-dashed border-line px-5 py-4 text-ink-muted")
              .children(
                "No items yet. Items saved from this project’s sessions, or added to it, appear here.",
              ),
          h.p
            .attr("role", "status")
            .class("text-ink-muted empty:sr-only")
            .children(failure !== undefined && describeFailure(failure, "load the latest items")),
        );
    },
  })
  .pipe(Component.provide([ListItems.layer, ReadStatus.layer]));
