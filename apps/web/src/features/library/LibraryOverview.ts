import { Equal, Redacted, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { Archive, LibraryBig, Plus, Trash2 } from "lucide";

import { AppRoute, libraryTrashHref } from "#/app/routes.ts";
import { isNextRefused, keepLoadedPages, loadedValue } from "#/rpc/keepLoaded.ts";
import { Button } from "#/ui/Button.ts";
import { clearsAppHeader } from "#/ui/clearsAppHeader.ts";
import { Icon } from "#/ui/Icon.ts";
import { pageLoadingMark, paneLoadingMark, PanelLoading } from "#/ui/Loading.ts";
import { plural } from "#/ui/plural.ts";
import { RefreshNotice } from "#/ui/RefreshNotice.ts";
import { SaveState } from "#/ui/SaveState.ts";
import { sectionBody } from "#/ui/sectionBand.ts";
import { Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { ProjectId } from "@fleetfrog/protocol/domain/history";
import {
  defaultLibraryView,
  LibraryView,
  type LibraryColumn,
} from "@fleetfrog/protocol/domain/preferences";
import { LibraryTarget, longestTitle } from "@fleetfrog/protocol/library/libraryItem";

import { emptyPanel, facetChips, searchingStatus, showMore } from "../overview/overviewFeedback.ts";
import { menuChoice, sortControl, ViewMenu } from "../overview/overviewMenus.ts";
import { addButtonClass, OverviewToolbar } from "../overview/OverviewToolbar.ts";
import { CurrentPreferences } from "../preferences/PreferencesService.ts";
import { SavePreference } from "../preferences/SavePreference.ts";
import { viewSaveNotice } from "../preferences/viewSaveNotice.ts";
import { openedFrom } from "../projects/openedFrom.ts";
import { LiveProjects } from "../projects/projectCommands.ts";
import { failureOf } from "../sessions/sessionFailure.ts";
import { loadedPlaces, noPlaces, noText } from "../sessions/sessionList.ts";
import { SearchText, Today, TypedText } from "../sessions/sessionQueries.ts";
import { AddItem, Saving } from "./adding/AddItem.ts";
import { cardGrid, libraryCard } from "./libraryCard.ts";
import { describeFailure } from "./libraryFailure.ts";
import { libraryFilterMenu } from "./libraryFilterMenu.ts";
import { countArgs, listArgs, settled, typedArgs } from "./libraryListing.ts";
import { CountItems, ListItems, ReadStatus, refreshLibrary, typedText } from "./libraryQueries.ts";
import { libraryHeader, libraryRow, libraryTableColumns, sortable } from "./libraryRow.ts";
import { LibraryType, typeNames } from "./libraryTypes.ts";
import { activeFacets, describeCounts, FacetPatch, LibraryPatch, noFacets } from "./libraryView.ts";
import { unavailableNotice } from "./unavailableNotice.ts";

export const LibraryRoute = AppRoute.subset(["Library"]);
export type LibraryRoute = typeof LibraryRoute.Type;

const OpenMenu = Schema.Literals(["filter", "view"]);

const Events = UiSchema.TaggedEnum({
  Searched: { text: SearchText },
  Narrowed: { search: LibraryPatch },
});

const Message = UiSchema.TaggedEnum({
  ChoseType: { selection: Schema.NullOr(LibraryType) },
  Searched: { text: SearchText },
  RequestedSearch: {},
  ClearedSearch: {},
  Filtered: { patch: FacetPatch },
  RemovedFilter: { patch: FacetPatch },
  FoundProject: { find: Schema.String },
  ShowedAll: {},
  ToggledMenu: { menu: OpenMenu, open: Schema.Boolean },
  ChangedView: { view: LibraryView },
  FinishedSave: { state: SaveState },
  Folded: { folded: Schema.Boolean },
  RequestedMore: {},
  Read: { refused: Schema.Boolean },
  Refined: {},
  Retried: {},
  OpenedAdd: {},
  ClosedAdd: {},
  Added: { item: LibraryTarget.fields.item },
});

const searchRef = Html.ref("Library search", "input");
const focusSearch = HtmlCommand.focus(searchRef, () => Component.noop);
const filterButton = Html.ref("Library filter", "button");

const narrowTo = (search: typeof LibraryPatch.Type) => Events.Narrowed({ search });

const layouts = [
  { value: "list", label: "List" },
  { value: "grid", label: "Grid" },
] as const;

export const LibraryOverview = Html.component({
  name: "LibraryOverview",
  props: Schema.Struct({
    owner: Schema.String,
    overview: LibraryRoute,
    shown: Schema.Boolean,
    text: SearchText,
    project: Schema.NullOr(ProjectId),
  }),
  model: Schema.Struct({
    menu: Schema.NullOr(OpenMenu),
    folded: Schema.Boolean,
    find: Schema.String,
    refused: Schema.Boolean,
    refined: Schema.Boolean,
    adding: Schema.Boolean,
  }),
  message: Message,
  events: Events,
  reads: { toasts: { provider: ToastProvider, optional: true } },
  queries: {
    projects: { query: LiveProjects, args: ({ props }) => ({ owner: props.owner }) },
    day: { query: Today, args: () => ({}) },
    preferences: { query: CurrentPreferences, args: () => ({}) },
    status: { query: ReadStatus, args: ({ props }) => ({ owner: props.owner }) },
    typed: { query: TypedText, debounce: "250 millis", args: ({ props }) => typedArgs(props) },
    counts: {
      query: CountItems,
      args: ({ props, queries }) => countArgs(settled(props, queries.typed), queries),
    },
    items: {
      query: ListItems,
      args: ({ props, queries }) => listArgs(settled(props, queries.typed), queries),
      onChange: (result) =>
        AsyncResult.isSuccess(result) && !result.waiting
          ? Message.Read({ refused: isNextRefused(result.value) })
          : undefined,
    },
  },
})
  .make({
    init: () => ({
      menu: null,
      folded: false,
      find: "",
      refused: false,
      refined: false,
      adding: false,
    }),
    onPropsChange: ({ shown, overview, text }, previous) => {
      if (!previous.shown) {
        return undefined;
      }

      if (!shown) {
        return Message.ClosedAdd();
      }

      return Equal.equals([overview, text], [previous.overview, previous.text])
        ? undefined
        : Message.Refined();
    },
    update: {
      ChoseType: ($, { selection }) => $.emit(narrowTo({ type: selection ?? undefined })),
      Searched: ($, { text }) => $.emit(Events.Searched({ text })),
      RequestedSearch: ($) =>
        $.run(focusSearch).run(HtmlCommand.select(searchRef, () => Component.noop)),
      ClearedSearch: ($) => $.emit(Events.Searched({ text: noText })).run(focusSearch),
      Filtered: ($, { patch }) => $.emit(narrowTo(patch)),
      RemovedFilter: ($, { patch }) =>
        $.emit(narrowTo(patch)).run(HtmlCommand.focus(filterButton, () => Component.noop)),
      FoundProject: ($, { find }) => $.evolve({ find }),
      ShowedAll: ($) =>
        $.emit(Events.Searched({ text: noText }))
          .emit(narrowTo({ type: undefined, ...noFacets }))
          .run(focusSearch),
      ToggledMenu: ($, { menu, open }) =>
        $.evolve({
          menu: (current) => (open ? menu : current === menu ? null : current),
          find: "",
        }),
      ChangedView: ($, { view }) =>
        $.run(
          Command.map(SavePreference.make({ patch: { library: view } }), (state) =>
            Message.FinishedSave({ state }),
          ),
        ),
      FinishedSave: ($, { state }) => $.send(ToastProvider, viewSaveNotice("library", state)),
      Folded: ($, { folded }) => $.evolve({ folded }),
      RequestedMore: ($) => $.loadMore("items"),
      Read: ($, { refused }) => $.evolve({ refused }),
      Refined: ($) => $.evolve({ refined: true }),
      Retried: ($) => $.run(refreshLibrary.make({})),
      OpenedAdd: ($) => $.evolve({ adding: true, menu: null }),
      ClosedAdd: ($) => $.evolve({ adding: false }),
      Added: ($, { item }) =>
        $.evolve({ adding: false }).run(
          Router.push(
            AppRoute,
            AppRoute.LibraryItem({ params: { item }, search: openedFrom($.props.project) }),
          ).pipe(Command.asNoop),
        ),
    },
    subscriptions: ({ props }) => [
      props.shown &&
        props.project === null &&
        HtmlSubscription.shortcuts([{ key: "/", message: Message.RequestedSearch() }]),
    ],
    view: (h, { menu, folded, find, refused, refined, adding }) => {
      const { overview, text, project } = h.props;
      const { search } = overview;
      const { preferences, projects, status: checked } = h.queries;
      const items = keepLoadedPages(h.queries.items, ({ next }) => next !== null);
      const places = loadedPlaces(projects) ?? noPlaces;
      const view = loadedValue(preferences)?.library ?? defaultLibraryView;
      const heading = project === null ? "h2" : "h3";
      const offers = (column: LibraryColumn) => project === null || column !== "project";

      const shownView =
        project === null
          ? view
          : { ...view, hiddenColumns: [...view.hiddenColumns, "project" as const] };

      const typed = typedText(text);

      const page = h.div.class(
        project === null
          ? "mx-auto w-full max-w-repositories flex-1 space-y-4 px-4 pt-4 pb-16 sm:px-8"
          : "space-y-4",
        clearsAppHeader,
      );

      const failure = refused ? new Denied() : failureOf(items);

      const failed =
        failure !== undefined &&
        h.div
          .key("failure")
          .class(emptyPanel)
          .children(
            h.p
              .attr("role", "alert")
              .class("max-w-lg text-ink")
              .children(describeFailure(failure, "load the Library")),
            Button(h, { onPress: Message.Retried() }).children("Try again"),
          );

      if (failure?._tag === "Denied") {
        return page.children(failed);
      }

      const counted = describeCounts(loadedValue(h.queries.counts), search, places, project);
      const facets = activeFacets(search, places);
      const narrowed = typed !== "" || facets.length > 0;
      const list = AsyncResult.isSuccess(items) ? items.value : null;
      const archived = list?.pages[0]?.archived || null;
      const more = list?.more ?? { _tag: "End" as const };
      const searching = typed !== "" && (h.queries.typed.waiting || items.waiting);
      const within = search.type === undefined ? "" : ` in ${typeNames[search.type]}`;

      const found =
        counted.found === null || searching ? null : plural(counted.found, "item") + within;

      const status = loadedValue(checked);
      const unavailable = status?.unavailable ?? null;
      const available = unavailable === null;

      const toggleMenu = (name: typeof OpenMenu.Type) => (open: boolean) =>
        Message.ToggledMenu({ menu: name, open });

      const changeView = (next: LibraryView) => Message.ChangedView({ view: next });

      const addButton = h.button
        .attr("type", "button")
        .disabled(!available)
        .class(addButtonClass)
        .on("click", Message.OpenedAdd());

      const chosenProject =
        project ?? (search.projects?.length === 1 ? (search.projects[0] ?? null) : null);

      return page.children(
        OverviewToolbar(h, {
          groups: {
            label: "Show type",
            choices: counted.types,
            saved: true,
            shown: true,
            selection: search.type ?? null,
            folded,
            onFold: (value) => Message.Folded({ folded: value }),
            onChoose: (selection) => Message.ChoseType({ selection }),
          },
          find: {
            shortcut: project === null,
            inputRef: searchRef,
            label: "Search the Library",
            value: Redacted.value(text),
            maxLength: longestTitle,
            onSearch: (value) => Message.Searched({ text: Redacted.make(value) }),
            onClear: Message.ClearedSearch(),
            filterMenu: libraryFilterMenu(h, {
              active: facets.length,
              search,
              counts: counted,
              archived,
              find,
              triggerRef: filterButton,
              open: menu === "filter",
              onOpenChange: toggleMenu("filter"),
              onFind: (value) => Message.FoundProject({ find: value }),
              onChange: (patch) => Message.Filtered({ patch }),
            }),
          },
          viewMenu: ViewMenu(h, {
            view,
            defaultView: defaultLibraryView,
            columns:
              view.layout === "list"
                ? libraryTableColumns.filter(({ column }) => offers(column))
                : null,
            order: [
              menuChoice(h, {
                legend: "Layout",
                choices: layouts,
                value: view.layout,
                onChange: (layout) => changeView({ ...view, layout }),
              }),
              typed === "" &&
                sortControl(h, {
                  sorts: sortable,
                  sort: view.sort,
                  startsAscending: "title",
                  onChange: (sort) =>
                    changeView({ ...view, sort: sort ?? defaultLibraryView.sort }),
                }),
            ],
            open: menu === "view",
            onOpenChange: toggleMenu("view"),
            onChange: changeView,
          }),
          add: addButton
            .key("add")
            .children(Icon(h, Plus), h.span.class("max-md:sr-only").children("Save item")),
        }),
        h.p
          .attr("role", "status")
          .class("sr-only")
          .children(
            searching ? searchingStatus(h) : narrowed && found !== null && `Found ${found}`,
          ),
        narrowed &&
          facetChips(h, {
            facets,
            searching,
            status: found,
            onRemove: (patch) => Message.RemovedFilter({ patch }),
          }),
        unavailable !== null && unavailableNotice(h, unavailable),
        RefreshNotice(h, {
          subject: "the Library",
          results: [h.queries.items, h.queries.counts],
          onRetry: Message.Retried(),
        }),
        failed,
        failure === undefined &&
          list === null &&
          (refined
            ? !searching && PanelLoading(h, "Loading the Library…")
            : project === null
              ? pageLoadingMark(h)
              : paneLoadingMark(h)),
        list !== null &&
          list.items.length > 0 &&
          (view.layout === "grid"
            ? h.ul
                .key("grid")
                .attrs({ "aria-label": "Items", "aria-busy": items.waiting ? "true" : undefined })
                .class(cardGrid)
                .children(
                  list.items.map((item) =>
                    libraryCard(h, item, { places, available, project, typed }),
                  ),
                )
            : h.section
                .key("list")
                .attrs({
                  "aria-labelledby": "library-items",
                  "aria-busy": items.waiting ? "true" : undefined,
                })
                .class("@container")
                .children(
                  libraryHeader(h, {
                    found: counted.found,
                    view: shownView,
                    heading,
                    defaultSort: defaultLibraryView.sort,
                    onSort: typed === "" ? (sort) => changeView({ ...view, sort }) : null,
                  }),
                  h.ul
                    .class(sectionBody)
                    .children(
                      list.items.map((item) =>
                        libraryRow(h, item, { places, view: shownView, available, project, typed }),
                      ),
                    ),
                )),
        list !== null &&
          list.items.length === 0 &&
          (narrowed || search.type !== undefined
            ? h.div
                .key("none")
                .class(emptyPanel)
                .children(
                  h.p
                    .attr("dir", "auto")
                    .children(
                      typed === ""
                        ? `No items match${within}.`
                        : `No items match "${typed}"${within}.`,
                    ),
                  Button(h, { onPress: Message.ShowedAll() }).children("Show all items"),
                )
            : h.div
                .key("empty")
                .class(emptyPanel)
                .children(
                  Icon(h, LibraryBig, "size-8"),
                  h[heading].class("text-lg font-semibold text-ink").children("No items yet"),
                  h.p
                    .class("max-w-md")
                    .children("Save a file here or ask an agent to save it for you."),
                  addButton.children(Icon(h, Plus), "Save item"),
                )),
        archived !== null &&
          (narrowed || list?.items.length === 0) &&
          h.div
            .key("archived")
            .class("text-center")
            .children(
              Button(h, {
                tone: "quiet",
                onPress: Message.Filtered({ patch: { archived: true } }),
              }).children(Icon(h, Archive), `Show ${plural(archived, "archived item")}`),
            ),
        showMore(h, {
          more,
          label: "Show more items",
          describe: (error) => describeFailure(error, "load more items"),
          onPress: Message.RequestedMore(),
        }),
        list !== null &&
          project === null &&
          h.p
            .key("trash")
            .class("text-center")
            .children(
              h.a
                .attr("href", libraryTrashHref)
                .class(
                  "inline-flex min-h-9 items-center gap-2 rounded-md px-2.5 text-sm font-medium text-ink-muted hover:bg-surface-raised hover:text-ink",
                )
                .children(Icon(h, Trash2), "Trash"),
            ),
        adding &&
          AddItem(h, {
            key: "add-item",
            props: {
              owner: h.props.owner,
              largest: status?.maximumFileBytes ?? null,
              saving: Saving.New({
                project: chosenProject,
                projects:
                  loadedValue(projects) &&
                  [...places.projects].map(([id, { name }]) => ({ id, name })),
              }),
            },
            onEmit: {
              Closed: () => Message.ClosedAdd(),
              Added: ({ item }) => Message.Added({ item }),
            },
          }),
      );
    },
  })
  .pipe(
    Component.provide([
      SavePreference.layer,
      LiveProjects.layer,
      Today.layer,
      TypedText.layer,
      ListItems.layer,
      CountItems.layer,
      ReadStatus.layer,
    ]),
  );
