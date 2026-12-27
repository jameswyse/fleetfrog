import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { MachineIcons } from "#/rpc/Hub.ts";
import { isOutdated, keepLoadedPages, loadedValue } from "#/rpc/keepLoaded.ts";
import { Button } from "#/ui/Button.ts";
import {
  changedMenu,
  ContextMenuChange,
  OpenContextMenu,
  type MenuArea,
} from "#/ui/ContextMenu.ts";
import { sectionBody, unclippedBody } from "#/ui/sectionBand.ts";
import { ProjectId } from "@fleetfrog/protocol/domain/history";
import { LibraryView, defaultLibraryView } from "@fleetfrog/protocol/domain/preferences";
import { itemsPerPage, LibraryFolder } from "@fleetfrog/protocol/library/libraryItem";

import { GroupDrag } from "../../groups/groupDrag.ts";
import { showMore } from "../../overview/overviewFeedback.ts";
import { CurrentPreferences } from "../../preferences/PreferencesService.ts";
import { LiveProjects } from "../../projects/projectCommands.ts";
import { failureOf } from "../../sessions/sessionFailure.ts";
import { loadedPlaces, noPlaces, noText } from "../../sessions/sessionList.ts";
import { Today } from "../../sessions/sessionQueries.ts";
import { ItemMenu, ItemRequest } from "../itemMenu.ts";
import { canLeaveFolder } from "../libraryDrag.ts";
import { describeFailure } from "../libraryFailure.ts";
import { itemsToShow, listArgs, withinProject } from "../libraryListing.ts";
import { ListItems, ReadStatus, refreshLibrary } from "../libraryQueries.ts";
import { itemSections, waitingItems } from "./itemSections.ts";
import { expectedSections, hasNamedFolder, sectionItems } from "./libraryGroups.ts";

const firstItems = 12;

const Requested = { request: ItemRequest };
const Events = UiSchema.TaggedEnum({ Requested });

const Message = UiSchema.TaggedEnum({
  Requested,
  ChangedActions: { change: ContextMenuChange },
  RequestedMore: {},
  Retried: {},
});
type Message = typeof Message.Type;

export const LibraryGroup = Html.component({
  name: "LibraryGroup",
  props: Schema.Struct({
    owner: Schema.String,
    overview: AppRoute.subset(["Library"]),
    project: Schema.NullOr(ProjectId),
    count: Schema.Int,
    folders: Schema.Array(
      Schema.Struct({ folder: Schema.NullOr(LibraryFolder), items: Schema.Int }),
    ),
    preview: Schema.NullOr(LibraryView),
    drag: Schema.NullOr(GroupDrag),
  }),
  model: Schema.Struct({ actions: Schema.NullOr(OpenContextMenu) }),
  message: Message,
  events: Events,
  queries: {
    projects: { query: LiveProjects, args: ({ props }) => ({ owner: props.owner }) },
    icons: { query: MachineIcons, args: () => ({}) },
    day: { query: Today, args: () => ({}) },
    preferences: { query: CurrentPreferences, args: () => ({}) },
    status: { query: ReadStatus, args: ({ props }) => ({ owner: props.owner }) },
    items: {
      query: ListItems,
      args: ({ props: { owner, overview, project, preview }, queries }) => {
        const listing = listArgs(
          { owner, overview, text: noText, project: null },
          queries,
          preview ?? undefined,
        );

        return listing && { ...withinProject(listing, project), first: firstItems };
      },
    },
  },
}).make({
  init: () => ({ actions: null }),
  update: {
    Requested: ($, { request }) => $.emit(Events.Requested({ request })),
    ChangedActions: ($, { change }) => $.evolve({ actions: changedMenu(change) }),
    RequestedMore: ($) => $.loadMore("items"),
    Retried: ($) => $.run(refreshLibrary.make({})),
  },
  view: (h, { actions }) => {
    const { overview, project, count, folders, drag } = h.props;
    const items = keepLoadedPages(h.queries.items, ({ next }) => next !== null);
    const list = AsyncResult.isSuccess(items) ? items.value : null;
    const shown = list && itemsToShow(list, overview.search, Math.min(count, firstItems));
    const day = loadedValue(h.queries.day);

    const view =
      h.props.preview ?? loadedValue(h.queries.preferences)?.library ?? defaultLibraryView;

    const failure = failureOf(shown === null ? h.queries.items : items);
    const archived = list?.pages[0]?.archived || null;
    const grid = view.layout === "grid";
    const heading = { id: `library-section-${project ?? "none"}`, heading: "h3" } as const;

    const places = loadedPlaces(h.queries.projects);
    const available = (loadedValue(h.queries.status)?.unavailable ?? null) === null;

    const body = h.div
      .key("body")
      .attr("aria-busy", items.waiting ? "true" : undefined)
      .class(grid ? unclippedBody + " space-y-5 p-4" : drag === null ? sectionBody : unclippedBody);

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

    if (list === null || shown === null || day === null) {
      return body.children(
        waitingItems(h, expectedSections({ folders, items: count }, view, firstItems), {
          ...heading,
          view,
        }),
      );
    }

    const next = Math.min(count - shown.items.length, itemsPerPage);

    const listed = (area: MenuArea<Message>) =>
      body.children(
        itemSections(
          h,
          sectionItems(shown.items, {
            view,
            day,
            hasFolders: hasNamedFolder(folders),
            offersNoFolder: canLeaveFolder(project, drag),
          }),
          {
            ...heading,
            places: places ?? noPlaces,
            icons: loadedValue(h.queries.icons) ?? [],
            view: { ...view, hiddenColumns: [...view.hiddenColumns, "project"] },
            available,
            project: null,
            typed: "",
            menu: { area, drag },
            owner: h.props.owner,
            folderOf: project,
          },
        ),
        showMore(h, {
          more: shown.more,
          label: next > 0 ? `Show ${next.toLocaleString()} more` : "Show more",
          className: grid ? "" : "border-t border-line px-4 py-2",
          describe: (error) => describeFailure(error, "load more items"),
          onPress: Message.RequestedMore(),
        }),
        archived !== null &&
          h.div
            .key("archived")
            .class("text-center text-sm " + (grid ? "" : "border-t border-line px-4 py-1"))
            .children(
              h.a
                .attr(
                  "href",
                  AppRoute.Library.href({
                    search: { ...overview.search, projects: [project], archived: true },
                  }),
                )
                .class(
                  "inline-flex min-h-9 items-center rounded-md px-2 text-ink-muted hover:text-ink hover:underline",
                )
                .children(`${archived.toLocaleString()} archived`),
            ),
        isOutdated([h.queries.items]) &&
          h.div
            .key("outdated")
            .class(
              "flex flex-wrap items-center justify-center gap-3 text-sm " +
                (grid ? "" : "border-t border-line px-4 py-2"),
            )
            .children(
              h.p.attr("role", "alert").children("Couldn’t refresh these items."),
              Button(h, {
                size: "compact",
                disabled: h.queries.items.waiting,
                focusableWhenDisabled: true,
                onPress: Message.Retried(),
              }).children("Try again"),
            ),
      );

    return ItemMenu(h, {
      key: "items",
      items: shown.items,
      project: null,
      available,
      movable: places !== null,
      open: actions,
      onChange: (change) => Message.ChangedActions({ change }),
      send: (request) => Message.Requested({ request }),
      view: listed,
    });
  },
});
