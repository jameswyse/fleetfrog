import { Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { isNextRefused, keepLoadedPages, loadedValue } from "#/rpc/keepLoaded.ts";
import { Button } from "#/ui/Button.ts";
import { forwardLink } from "#/ui/forwardLink.ts";
import { paneLoadingMark } from "#/ui/Loading.ts";
import { RefreshNotice } from "#/ui/RefreshNotice.ts";
import { Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { ProjectId } from "@fleetfrog/protocol/domain/history";
import { defaultLibraryView } from "@fleetfrog/protocol/domain/preferences";

import { describeFailure } from "../../library/libraryFailure.ts";
import { newestFirst } from "../../library/libraryListing.ts";
import { ListItems, ReadStatus, refreshLibrary } from "../../library/libraryQueries.ts";
import { libraryHeader, libraryRow } from "../../library/libraryRow.ts";
import { emptyPanel, showMore } from "../../overview/overviewFeedback.ts";
import { CurrentPreferences } from "../../preferences/PreferencesService.ts";
import { failureOf } from "../../sessions/sessionFailure.ts";
import { loadedPlaces, noPlaces, noText } from "../../sessions/sessionList.ts";
import { LiveProjects } from "../projectCommands.ts";

const Message = UiSchema.TaggedEnum({ RequestedMore: {}, Retried: {} });

export const ProjectLibrary = Html.component({
  name: "ProjectLibrary",
  props: Schema.Struct({ owner: Schema.String, project: ProjectId }),
  model: Schema.Null,
  message: Message,
  queries: {
    projects: { query: LiveProjects, args: ({ props: { owner } }) => ({ owner }) },
    preferences: { query: CurrentPreferences, args: () => ({}) },
    status: { query: ReadStatus, args: ({ props: { owner } }) => ({ owner }) },
    items: {
      query: ListItems,
      args: ({ props: { owner, project } }) => ({
        owner,
        text: noText,
        filter: { projects: [project] as const },
        sort: newestFirst,
      }),
    },
  },
})
  .make({
    init: () => null,
    update: {
      RequestedMore: ($) => $.loadMore("items"),
      Retried: ($) => $.run(refreshLibrary.make({})),
    },
    view: (h) => {
      const { project } = h.props;
      const { projects, preferences, status } = h.queries;
      const items = keepLoadedPages(h.queries.items, ({ next }) => next !== null);
      const list = loadedValue(items);
      const failure = list !== null && isNextRefused(list) ? new Denied() : failureOf(items);
      const saved = loadedValue(preferences)?.library ?? defaultLibraryView;

      const view = {
        ...saved,
        sort: newestFirst,
        hiddenColumns: [...saved.hiddenColumns, "project" as const],
      };

      const section = h.section.class("@container space-y-2");

      if (failure !== undefined && (list === null || failure?._tag === "Denied")) {
        return section.children(
          h.div
            .class(emptyPanel)
            .children(
              h.p.attr("role", "alert").children(describeFailure(failure, "load the Library")),
              Button(h, { onPress: Message.Retried() }).children("Try again"),
            ),
        );
      }

      if (list === null) {
        return section.children(paneLoadingMark(h));
      }

      return section.children(
        h.div
          .class("flex min-h-9 items-center")
          .children(
            h.h3.class("font-semibold").children("Library"),
            forwardLink(
              h,
              AppRoute.Library.href({ search: { projects: [project] } }),
              "Open in Library",
            ),
          ),
        RefreshNotice(h, {
          subject: "the Library",
          results: [h.queries.items],
          onRetry: Message.Retried(),
        }),
        list.items.length === 0
          ? h.p
              .class("rounded-xl border border-dashed border-line px-5 py-4 text-ink-muted")
              .children("No items yet. Save one from the Library, or ask an agent to.")
          : h.div.class("space-y-1.5").children(
              libraryHeader(h, {
                found: null,
                view,
                defaultSort: newestFirst,
                onSort: null,
              }),
              h.ul.class("overflow-hidden rounded-xl border border-line bg-surface").children(
                list.items.map((item) =>
                  libraryRow(h, item, {
                    places: loadedPlaces(projects) ?? noPlaces,
                    view,
                    available: (loadedValue(status)?.unavailable ?? null) === null,
                    openedFrom: project,
                  }),
                ),
              ),
            ),
        showMore(h, {
          more: list.more,
          label: "Show more items",
          describe: (error) => describeFailure(error, "load more items"),
          onPress: Message.RequestedMore(),
        }),
      );
    },
  })
  .pipe(Component.provide([LiveProjects.layer, ListItems.layer, ReadStatus.layer]));
