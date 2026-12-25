import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { keepLoadedPages, loadedValue } from "#/rpc/keepLoaded.ts";
import { Button } from "#/ui/Button.ts";
import { sectionBody, unclippedBody } from "#/ui/sectionBand.ts";
import { ProjectId } from "@fleetfrog/protocol/domain/history";
import { defaultLibraryView } from "@fleetfrog/protocol/domain/preferences";

import { showMore } from "../../overview/overviewFeedback.ts";
import { CurrentPreferences } from "../../preferences/PreferencesService.ts";
import { LiveProjects } from "../../projects/projectCommands.ts";
import { failureOf } from "../../sessions/sessionFailure.ts";
import { loadedPlaces, noPlaces, noText } from "../../sessions/sessionList.ts";
import { Today } from "../../sessions/sessionQueries.ts";
import { describeFailure } from "../libraryFailure.ts";
import { listArgs, withinProject } from "../libraryListing.ts";
import { ListItems, ReadStatus, refreshLibrary } from "../libraryQueries.ts";
import { itemSections, waitingItems } from "./itemSections.ts";
import { sectionItems } from "./libraryGroups.ts";

const firstItems = 12;

const Message = UiSchema.TaggedEnum({ RequestedMore: {}, Retried: {} });

export const LibraryGroup = Html.component({
  name: "LibraryGroup",
  props: Schema.Struct({
    owner: Schema.String,
    overview: AppRoute.subset(["Library"]),
    project: Schema.NullOr(ProjectId),
    count: Schema.Int,
  }),
  model: Schema.Null,
  message: Message,
  queries: {
    projects: { query: LiveProjects, args: ({ props }) => ({ owner: props.owner }) },
    day: { query: Today, args: () => ({}) },
    preferences: { query: CurrentPreferences, args: () => ({}) },
    status: { query: ReadStatus, args: ({ props }) => ({ owner: props.owner }) },
    items: {
      query: ListItems,
      args: ({ props: { owner, overview, project }, queries }) => {
        const listing = listArgs({ owner, overview, text: noText, project: null }, queries);

        return listing && { ...withinProject(listing, project), first: firstItems };
      },
    },
  },
}).make({
  init: () => null,
  update: {
    RequestedMore: ($) => $.loadMore("items"),
    Retried: ($) => $.run(refreshLibrary.make({})),
  },
  view: (h) => {
    const { overview, project, count } = h.props;
    const items = keepLoadedPages(h.queries.items, ({ next }) => next !== null);
    const list = AsyncResult.isSuccess(items) ? items.value : null;
    const day = loadedValue(h.queries.day);
    const view = loadedValue(h.queries.preferences)?.library ?? defaultLibraryView;
    const failure = failureOf(items);
    const archived = list?.pages[0]?.archived || null;
    const grid = view.layout === "grid";
    const padded = grid ? "" : "px-4 py-2";

    const body = h.div
      .key("body")
      .attr("aria-busy", items.waiting ? "true" : undefined)
      .class(grid ? unclippedBody + " space-y-5 p-4" : sectionBody);

    if (failure !== undefined) {
      return body.children(
        h.div
          .key("failure")
          .class("flex flex-col items-center gap-3 px-4 py-6 text-center text-sm")
          .children(
            h.p.attr("role", "alert").children(describeFailure(failure, "load these items")),
            Button(h, { onPress: Message.Retried() }).children("Try again"),
          ),
      );
    }

    if (list === null || day === null) {
      return body.children(waitingItems(h, Math.min(count, firstItems), view));
    }

    const remaining = count - list.items.length;

    return body.children(
      itemSections(h, sectionItems(list.items, view, day), {
        id: `library-section-${project ?? "none"}`,
        heading: "h3",
        places: loadedPlaces(h.queries.projects) ?? noPlaces,
        view: { ...view, hiddenColumns: [...view.hiddenColumns, "project"] },
        available: (loadedValue(h.queries.status)?.unavailable ?? null) === null,
        project: null,
        typed: "",
      }),
      (list.more._tag !== "End" || archived !== null) &&
        h.div
          .key("footer")
          .class(
            "flex flex-wrap items-center justify-center gap-x-3 gap-y-1 " +
              padded +
              (grid ? "" : " border-t border-line"),
          )
          .children(
            showMore(h, {
              more: list.more,
              label: remaining > 0 ? `Show ${remaining.toLocaleString()} more` : "Show more",
              describe: (error) => describeFailure(error, "load more items"),
              onPress: Message.RequestedMore(),
            }),
            archived !== null &&
              h.a
                .key("archived")
                .attr(
                  "href",
                  AppRoute.Library.href({
                    search: { ...overview.search, projects: [project], archived: true },
                  }),
                )
                .class(
                  "inline-flex min-h-9 items-center rounded-md px-2 text-sm text-ink-muted hover:text-ink hover:underline",
                )
                .children(`${archived.toLocaleString()} archived`),
          ),
    );
  },
});
