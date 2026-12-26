import { Equal, Redacted, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { Archive, ChevronDown, LibraryBig, Plus, Trash2 } from "lucide";

import { AppRoute, libraryTrashHref } from "#/app/routes.ts";
import { MachineIcons } from "#/rpc/Hub.ts";
import { isNextRefused, keepLoadedPages, loadedValue } from "#/rpc/keepLoaded.ts";
import { Button } from "#/ui/Button.ts";
import { clearsAppHeader } from "#/ui/clearsAppHeader.ts";
import { changedMenu, ContextMenuChange, OpenContextMenu } from "#/ui/ContextMenu.ts";
import { Icon } from "#/ui/Icon.ts";
import { pageLoadingMark, paneLoadingMark, PanelLoading } from "#/ui/Loading.ts";
import { plural } from "#/ui/plural.ts";
import { RefreshNotice } from "#/ui/RefreshNotice.ts";
import { SaveState } from "#/ui/SaveState.ts";
import { sectionBody } from "#/ui/sectionBand.ts";
import { Switch } from "#/ui/TextField.ts";
import { Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { ProjectId } from "@fleetfrog/protocol/domain/history";
import {
  defaultLibraryView,
  LibraryView,
  type LibraryColumn,
} from "@fleetfrog/protocol/domain/preferences";
import { itemsPerPage, LibraryTarget, longestTitle } from "@fleetfrog/protocol/library/libraryItem";

import { emptyPanel, facetChips, searchingStatus, showMore } from "../overview/overviewFeedback.ts";
import { menuChoice, menuRow, sortControl, toggled, ViewMenu } from "../overview/overviewMenus.ts";
import { addButtonClass, OverviewToolbar } from "../overview/OverviewToolbar.ts";
import { CurrentPreferences } from "../preferences/PreferencesService.ts";
import { SavePreference } from "../preferences/SavePreference.ts";
import { viewSaveNotice } from "../preferences/viewSaveNotice.ts";
import { openedFrom } from "../projects/openedFrom.ts";
import { LiveProjects } from "../projects/projectCommands.ts";
import { failureOf } from "../sessions/sessionFailure.ts";
import { loadedPlaces, noPlaces, noText } from "../sessions/sessionList.ts";
import { SearchText, Today, TypedText } from "../sessions/sessionQueries.ts";
import { projectOf } from "../sessions/sessionsView.ts";
import { AddItem, Saving } from "./adding/AddItem.ts";
import { groupBand } from "./groups/groupBand.ts";
import { itemSections, waitingItems } from "./groups/itemSections.ts";
import { LibraryGroup } from "./groups/LibraryGroup.ts";
import {
  countItems,
  expectedSections,
  foldOlder,
  groupKey,
  projectGroups,
  sectionItems,
  shownSections,
} from "./groups/libraryGroups.ts";
import { projectPanel } from "./groups/projectPanel.ts";
import { describeFailure } from "./libraryFailure.ts";
import { libraryFilterMenu } from "./libraryFilterMenu.ts";
import {
  countArgs,
  isGrouped,
  itemsToShow,
  listArgs,
  newestFirst,
  settled,
  typedArgs,
} from "./libraryListing.ts";
import { CountItems, ListItems, ReadStatus, refreshLibrary, typedText } from "./libraryQueries.ts";
import { libraryHeader, libraryTableColumns, sortable } from "./libraryRow.ts";
import { LibraryType, typeNames } from "./libraryTypes.ts";
import {
  activeFacets,
  describeCounts,
  FacetPatch,
  foundRows,
  LibraryPatch,
  noFacets,
  onlyProject,
} from "./libraryView.ts";
import { unavailableNotice } from "./unavailableNotice.ts";

import type { Day } from "../sessions/sessionQueries.ts";
import type { ProjectGroup } from "./groups/libraryGroups.ts";

const LibraryRoute = AppRoute.subset(["Library"]);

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
  ChangedActions: { change: ContextMenuChange },
  ChangedView: { view: LibraryView },
  ToggledGroup: { opened: Schema.Array(Schema.NullOr(ProjectId)), older: Schema.Boolean },
  ToggledOlder: { older: Schema.Boolean },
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

const sectionings = [
  { value: "folder", label: "Folder" },
  { value: "date", label: "Date" },
  { value: "none", label: "None" },
] as const;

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
    actions: Schema.NullOr(OpenContextMenu),
    folded: Schema.Boolean,
    find: Schema.String,
    refused: Schema.Boolean,
    refined: Schema.Boolean,
    adding: Schema.Boolean,
    older: Schema.NullOr(Schema.Boolean),
  }),
  message: Message,
  events: Events,
  reads: { toasts: { provider: ToastProvider, optional: true } },
  queries: {
    projects: { query: LiveProjects, args: ({ props }) => ({ owner: props.owner }) },
    icons: { query: MachineIcons, args: () => ({}) },
    day: { query: Today, args: () => ({}) },
    preferences: { query: CurrentPreferences, args: () => ({}) },
    status: { query: ReadStatus, args: ({ props }) => ({ owner: props.owner }) },
    typed: { query: TypedText, debounce: "250 millis", args: ({ props }) => typedArgs(props) },
    counts: {
      query: CountItems,
      args: ({ props, queries }) => countArgs(settled(props, queries.typed), queries),
    },
    archived: {
      query: CountItems,
      args: ({ props, queries }) => {
        const listed = settled(props, queries.typed);
        const counted = countArgs(listed, queries);

        return counted && isGrouped(listed) && !props.overview.search.archived
          ? { ...counted, archived: true }
          : undefined;
      },
    },
    items: {
      query: ListItems,
      args: ({ props, queries }) => {
        const listed = settled(props, queries.typed);

        return isGrouped(listed) ? undefined : listArgs(listed, queries);
      },
      onChange: (result) =>
        AsyncResult.isSuccess(result) && !result.waiting
          ? Message.Read({ refused: isNextRefused(result.value) })
          : undefined,
    },
  },
  children: ({ props, queries }) => {
    const { owner, overview, project } = props;
    const opened = loadedValue(queries.preferences)?.openLibraryProjects ?? [];

    const groups = projectGroups(
      foundRows(
        isGrouped(settled(props, queries.typed)) ? loadedValue(queries.counts) : null,
        overview.search,
        project,
      ),
    );

    const open = new Map(
      groups
        .filter((group) => groups.length === 1 || opened.some((id) => id === group.project))
        .map((group) => [group.key, group]),
    );

    return {
      groups: Component.childMany(LibraryGroup, {
        keys: [...open.keys()],
        props: (key) => ({
          owner,
          overview,
          project: open.get(key)?.project ?? null,
          count: open.get(key)?.items ?? 0,
          folders: open.get(key)?.folders ?? [],
        }),
      }),
    };
  },
})
  .make({
    init: () => ({
      menu: null,
      actions: null,
      folded: false,
      find: "",
      refused: false,
      refined: false,
      adding: false,
      older: null,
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
      ToggledGroup: ($, { opened, older }) =>
        $.evolve({ older: (current) => older || current }).run(
          Command.map(SavePreference.make({ patch: { openLibraryProjects: opened } }), (state) =>
            Message.FinishedSave({ state }),
          ),
        ),
      ToggledOlder: ($, { older }) => $.evolve({ older }),
      FinishedSave: ($, { state }) => $.send(ToastProvider, viewSaveNotice("library", state)),
      Folded: ($, { folded }) => $.evolve({ folded }),
      RequestedMore: ($) => $.loadMore("items"),
      Read: ($, { refused }) => $.evolve({ refused }),
      Refined: ($) => $.evolve({ refined: true }),
      Retried: ($) => $.run(refreshLibrary.make({})),
      OpenedAdd: ($) => $.evolve({ adding: true, menu: null }),
      ChangedActions: ($, { change }) => $.evolve({ actions: changedMenu(change) }),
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
    view: (h, { menu, actions, folded, find, refused, refined, adding, older }) => {
      const { overview, text, project } = h.props;
      const { search } = overview;
      const { preferences, projects, status: checked } = h.queries;
      const items = keepLoadedPages(h.queries.items, ({ next }) => next !== null);
      const places = loadedPlaces(projects) ?? noPlaces;
      const view = loadedValue(preferences)?.library ?? defaultLibraryView;
      const heading = project === null ? "h2" : "h3";
      const typed = typedText(text);
      const grouped = isGrouped(settled(h.props, h.queries.typed));
      const showsProjects = !grouped && onlyProject(search, project) === undefined;
      const offers = (column: LibraryColumn) => showsProjects || column !== "project";

      const shownView = showsProjects
        ? view
        : { ...view, hiddenColumns: [...view.hiddenColumns, "project" as const] };

      const page = h.div.class(
        project === null
          ? "mx-auto w-full max-w-repositories flex-1 space-y-4 px-4 pt-4 pb-16 sm:px-8"
          : "space-y-4",
        clearsAppHeader,
      );

      const listing = grouped ? h.queries.counts : items;
      const failure = refused ? new Denied() : failureOf(listing);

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

      const counts = loadedValue(h.queries.counts);
      const day = loadedValue(h.queries.day);
      const counted = describeCounts(counts, search, places, project);
      const facets = activeFacets(search, places);
      const narrowed = typed !== "" || facets.length > 0;
      const list = AsyncResult.isSuccess(items) ? items.value : null;

      const shownList =
        list === null || counted.found === null
          ? list
          : itemsToShow(list, search, Math.min(counted.found, itemsPerPage));

      const loaded = grouped ? counts !== null && loadedValue(preferences) !== null : list !== null;

      const empty =
        loaded && (grouped ? counted.groups.length === 0 : shownList?.items.length === 0);

      const archived =
        (grouped
          ? countItems(foundRows(loadedValue(h.queries.archived), search, project))
          : list?.pages[0]?.archived) || null;

      const more = shownList?.more ?? { _tag: "End" as const };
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

      const frame = {
        id: "library-section",
        heading: project === null ? "h3" : "h4",
      } as const;

      const waitingFor = {
        folders: counted.groups.flatMap(({ folders }) => folders),
        items: counted.found ?? 0,
      };

      const listed =
        list !== null &&
        day !== null &&
        (shownList === null
          ? waitingItems(
              h,
              expectedSections(
                waitingFor,
                typed === "" ? view : { ...view, sections: "none" },
                itemsPerPage,
              ),
              { ...frame, view },
            )
          : itemSections(
              h,
              typed === ""
                ? sectionItems(shownList.items, { view, day, hasFolders: counted.hasFolders })
                : [{ key: "items", title: null, items: shownList.items }],
              {
                ...frame,
                places,
                icons: loadedValue(h.queries.icons) ?? [],
                view: shownView,
                available,
                project,
                typed,
              },
            ));

      const opened = loadedValue(preferences)?.openLibraryProjects ?? [];

      const groupList = (today: Day) => {
        const folds = foldOlder(counted.groups, today);

        const showsOlder =
          older ?? folds.older.some(({ key }) => opened.some((id) => groupKey(id) === key));

        const band = (group: ProjectGroup) => {
          const alone = counted.groups.length === 1;
          const body = h.children.groups(group.key);
          const known = opened.find((id) => groupKey(id) === group.key);

          return groupBand(h, group, {
            place:
              alone && group.project === null
                ? { ...projectOf(places, null), name: "Items" }
                : projectOf(places, group.project),
            body,
            onToggle: alone
              ? null
              : Message.ToggledGroup({
                  opened: toggled(opened, known ?? group.project, known === undefined),
                  older: showsOlder,
                }),
          });
        };

        return h.div
          .key("groups")
          .attr("aria-busy", h.queries.counts.waiting ? "true" : undefined)
          .class("space-y-3")
          .children(
            folds.recent.map(band),
            folds.older.length > 0 &&
              h.button
                .key("older")
                .attrs({ type: "button", "aria-expanded": showsOlder ? "true" : "false" })
                .on("click", Message.ToggledOlder({ older: !showsOlder }))
                .class(
                  "flex min-h-10.5 w-full items-center gap-2.5 rounded-xl border border-dashed border-line px-4 text-start text-sm font-medium text-ink-muted hover:bg-surface-raised hover:text-ink",
                )
                .children(
                  Icon(h, ChevronDown, "size-4 " + (showsOlder ? "" : "-rotate-90 rtl:rotate-90")),
                  plural(folds.older.length, "older project"),
                ),
            showsOlder && folds.older.map(band),
          );
      };

      const results = [
        failed,
        failure === undefined &&
          !loaded &&
          (refined
            ? !searching && PanelLoading(h, "Loading the Library…")
            : project === null
              ? pageLoadingMark(h)
              : paneLoadingMark(h)),
        grouped && loaded && day !== null && groupList(day),
        !grouped &&
          list !== null &&
          !empty &&
          (view.layout === "grid"
            ? h.div
                .key("grid")
                .attr("aria-busy", items.waiting ? "true" : undefined)
                .class("@container space-y-5")
                .children(listed)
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
                  h.div.class(sectionBody).children(listed),
                )),
        empty &&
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
          (narrowed || empty) &&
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
        loaded &&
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
      ];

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
            grouping: [
              typed === "" &&
                menuChoice(h, {
                  legend: "Group by",
                  choices: sectionings.filter(
                    ({ value }) => value !== "folder" || counted.hasFolders,
                  ),
                  value: shownSections(view, counted.hasFolders),
                  onChange: (sections) =>
                    changeView({
                      ...view,
                      sections,
                      sort:
                        sections === "date" && view.sort.by !== "saved" ? newestFirst : view.sort,
                    }),
                }),
              typed === "" &&
                h.p
                  .key("date-order")
                  .class("max-w-64 px-3 pb-1 text-xs text-ink-muted")
                  .children("Date groups need items sorted by Saved."),
              project === null &&
                h.div.class(menuRow + " max-lg:hidden").children(
                  h.span.attr("aria-hidden", "true").children("Project panel"),
                  Switch(h, {
                    label: "Project panel",
                    checked: view.sidebar,
                    onToggle: (sidebar) => changeView({ ...view, sidebar }),
                  }),
                ),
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
        view.sidebar && project === null
          ? h.div
              .key("panels")
              .class("lg:grid lg:grid-cols-[15rem_minmax(0,1fr)] lg:items-start lg:gap-6")
              .children(
                projectPanel(h, {
                  search,
                  counted,
                  places,
                  menu: actions,
                  onMenu: (change) => Message.ChangedActions({ change }),
                }),
                h.div.key("results").class("space-y-4").children(results),
              )
          : results,
        adding &&
          AddItem(h, {
            key: "add-item",
            props: {
              owner: h.props.owner,
              largest: status?.maximumFileBytes ?? null,
              saving: Saving.New({
                project: onlyProject(search, project) ?? null,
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
