import { Equal, Redacted, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Mount, Router, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";
import { Sortable, ToastProvider } from "effect/ui/kit";
import { Archive, ChevronDown, Grid2x2, Grid3x3, LibraryBig, Plus, Trash2 } from "lucide";

import { AppRoute, libraryTrashHref } from "#/app/routes.ts";
import { MachineIcons } from "#/rpc/Hub.ts";
import { isNextRefused, keepLoadedPages, loadedValue } from "#/rpc/keepLoaded.ts";
import { Button } from "#/ui/Button.ts";
import { clearsAppHeader } from "#/ui/clearsAppHeader.ts";
import {
  changedMenu,
  ContextMenuChange,
  OpenContextMenu,
  type MenuArea,
} from "#/ui/ContextMenu.ts";
import { Icon } from "#/ui/Icon.ts";
import { keepRowFocus } from "#/ui/keepRowFocus.ts";
import { pageLoadingMark, paneLoadingMark, PanelLoading } from "#/ui/Loading.ts";
import { plural } from "#/ui/plural.ts";
import { RefreshNotice } from "#/ui/RefreshNotice.ts";
import { SaveState } from "#/ui/SaveState.ts";
import { sectionBody, unclippedBody } from "#/ui/sectionBand.ts";
import { Switch } from "#/ui/TextField.ts";
import { Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { ProjectId } from "@fleetfrog/protocol/domain/history";
import {
  defaultLibraryView,
  LibraryView,
  type LibraryColumn,
} from "@fleetfrog/protocol/domain/preferences";
import { itemsPerPage, LibraryTarget, longestTitle } from "@fleetfrog/protocol/library/libraryItem";

import {
  afterDrag,
  DragEvent,
  GroupDrag,
  holdsLiftedRow,
  TrackGroupDrag,
} from "../groups/groupDrag.ts";
import { FilterBar } from "../overview/filters/FilterBar.ts";
import { isFiltered } from "../overview/filters/pageFilters.ts";
import { LayoutButtons, rowHeights } from "../overview/LayoutButtons.ts";
import { LoadFailed } from "../overview/LoadFailed.ts";
import { emptyPanel, showMore } from "../overview/overviewFeedback.ts";
import {
  addButtonClass,
  menuChoice,
  menuRow,
  sortControl,
  toggled,
  DisplayOptions,
} from "../overview/overviewMenus.ts";
import { overviewSearch } from "../overview/overviewSearch.ts";
import { PhoneView, rememberDetails, watchPhoneView } from "../overview/phoneDetails.ts";
import { editView, preview, viewDraft, type ViewDraft } from "../overview/ViewDialog.ts";
import { CurrentPreferences } from "../preferences/PreferencesService.ts";
import { SavePreference, saveView } from "../preferences/SavePreference.ts";
import { viewSaveNotice } from "../preferences/viewSaveNotice.ts";
import { openedFrom } from "../projects/openedFrom.ts";
import { LiveProjects } from "../projects/projectCommands.ts";
import { failureOf } from "../sessions/sessionFailure.ts";
import { loadedPlaces, noPlaces, noText, settled } from "../sessions/sessionList.ts";
import { SearchText, Today, TypedText } from "../sessions/sessionQueries.ts";
import { projectOf } from "../sessions/sessionsView.ts";
import { AddItem, Saving } from "./adding/AddItem.ts";
import { ChangeArchive } from "./archive/ChangeArchive.ts";
import { EditItem } from "./folders/EditItem.ts";
import { renamedFolders } from "./folders/renamedFolders.ts";
import { groupBand } from "./groups/groupBand.ts";
import { itemSections, waitingItems } from "./groups/itemSections.ts";
import { LibraryGroup } from "./groups/LibraryGroup.ts";
import {
  countItems,
  expectedSections,
  foldOlder,
  groupKey,
  outsideFolders,
  projectGroups,
  sectionItems,
  shownSections,
  unlistedProjects,
} from "./groups/libraryGroups.ts";
import { ProjectMenu, type ProjectArea } from "./groups/projectMenu.ts";
import { projectPanel } from "./groups/projectPanel.ts";
import { itemDialog } from "./itemDialog.ts";
import { ItemMenu, ItemRequest } from "./itemMenu.ts";
import {
  announceResult,
  answerRequest,
  clearedResult,
  editItem,
  ItemResult,
} from "./itemRequests.ts";
import { canLeaveFolder, droppedAt } from "./libraryDrag.ts";
import { describeFailure } from "./libraryFailure.ts";
import { libraryFilters, LibraryPatch, noFilters } from "./libraryFilters.ts";
import {
  countArgs,
  isGrouped,
  itemsToShow,
  listArgs,
  newestFirst,
  typedArgs,
} from "./libraryListing.ts";
import { CountItems, ListItems, ReadStatus, refreshLibrary, typedText } from "./libraryQueries.ts";
import { libraryHeader, libraryTableColumns, sortable } from "./libraryRow.ts";
import { typeNames } from "./libraryTypes.ts";
import { describeCounts, foundRows, onlyProject } from "./libraryView.ts";
import { ChangeItem } from "./trash/ChangeItem.ts";
import { unavailableNotice } from "./unavailableNotice.ts";

import type { Day } from "../sessions/sessionQueries.ts";
import type { ProjectGroup } from "./groups/libraryGroups.ts";

const LibraryRoute = AppRoute.subset(["Library"]);

const Events = UiSchema.TaggedEnum({
  Searched: { text: SearchText },
  Narrowed: { search: LibraryPatch },
});

const Message = UiSchema.TaggedEnum({
  Searched: { text: SearchText },
  Resized: PhoneView.fields,
  RequestedSearch: {},
  ClearedSearch: {},
  Filtered: { patch: LibraryPatch },
  ShowedAll: {},
  ToggledView: { draft: viewDraft(LibraryView) },
  ChangedActions: { change: ContextMenuChange },
  ChangedView: { view: LibraryView },
  ToggledGroup: { opened: Schema.Array(Schema.NullOr(ProjectId)), older: Schema.Boolean },
  ToggledOlder: { older: Schema.Boolean },
  FinishedSave: { state: SaveState },
  RequestedMore: {},
  Read: { refused: Schema.Boolean },
  Refined: {},
  Retried: {},
  OpenedAdd: {},
  ClosedAdd: {},
  Added: { item: LibraryTarget.fields.item },
  ChangedItemActions: { change: ContextMenuChange },
  Requested: { request: ItemRequest },
  ClosedDialog: {},
  Finished: ItemResult.fields,
  FinishedDialog: ItemResult.fields,
  Dragged: { event: DragEvent },
  Dropped: { id: Schema.String, list: Schema.String },
});
type Message = typeof Message.Type;

const searchRef = Html.ref("Library search", "input");
const focusSearch = HtmlCommand.focus(searchRef, () => Component.noop);

const narrowTo = (search: LibraryPatch) => Events.Narrowed({ search });

const sectionings = [
  { value: "folder", label: "Folder" },
  { value: "date", label: "Date" },
  { value: "none", label: "None" },
] as const;

const layouts = [
  ...rowHeights,
  { value: "small", label: "Small grid", icon: Grid3x3 },
  { value: "big", label: "Big grid", icon: Grid2x2 },
] as const;

type Layout = (typeof layouts)[number]["value"];

function layoutOf(view: LibraryView): Layout {
  return view.layout === "grid"
    ? view.smallTiles
      ? "small"
      : "big"
    : view.compact
      ? "compact"
      : "regular";
}

function withLayout(view: LibraryView, layout: Layout): LibraryView {
  return layout === "regular" || layout === "compact"
    ? { ...view, layout: "list", compact: layout === "compact" }
    : { ...view, layout: "grid", smallTiles: layout === "small" };
}

const withOrder = (saved: LibraryView, { sort, sections }: LibraryView) => ({
  ...saved,
  sort,
  sections,
});

function listingView(
  saved: LibraryView,
  { phone, details, viewing }: typeof PhoneView.Type & { viewing: ViewDraft<LibraryView> },
) {
  const view = preview(viewing) ?? saved;
  const simple = phone && !(viewing?.preview ? (viewing.details ?? details) : details);

  return { simple, view: simple ? withLayout(withOrder(saved, view), "compact") : view };
}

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
    ...PhoneView.fields,
    viewing: viewDraft(LibraryView),
    actions: Schema.NullOr(OpenContextMenu),
    refused: Schema.Boolean,
    refined: Schema.Boolean,
    adding: Schema.Boolean,
    older: Schema.NullOr(Schema.Boolean),
    itemActions: Schema.NullOr(OpenContextMenu),
    dialog: Schema.NullOr(ItemRequest),
    drag: Schema.NullOr(GroupDrag),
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
      args: ({ props, queries, model }) => {
        const listed = settled(props, queries.typed);

        return isGrouped(listed) ? undefined : listArgs(listed, queries, preview(model.viewing));
      },
      onChange: (result) =>
        AsyncResult.isSuccess(result) && !result.waiting
          ? Message.Read({ refused: isNextRefused(result.value) })
          : undefined,
    },
  },
  children: ({ props, queries, model }) => {
    const { owner, overview, project } = props;
    const preferences = loadedValue(queries.preferences);
    const opened = preferences?.openLibraryProjects ?? [];
    const display = listingView(preferences?.library ?? defaultLibraryView, model);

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
          drag: model.drag,
          ...display,
        }),
        onEmit: ({ request }) => Message.Requested({ request }),
      }),
    };
  },
})
  .make({
    init: () => ({
      phone: false,
      details: false,
      viewing: null,
      actions: null,
      refused: false,
      refined: false,
      adding: false,
      older: null,
      itemActions: null,
      dialog: null,
      drag: null,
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
      Resized: ($, { phone, details }) => $.evolve({ phone, details }),
      Searched: ($, { text }) => $.emit(Events.Searched({ text })),
      RequestedSearch: ($) =>
        $.run(focusSearch).run(HtmlCommand.select(searchRef, () => Component.noop)),
      ClearedSearch: ($) => $.emit(Events.Searched({ text: noText })).run(focusSearch),
      Filtered: ($, { patch }) => $.emit(narrowTo(patch)),
      ShowedAll: ($) =>
        $.emit(Events.Searched({ text: noText }))
          .emit(narrowTo(noFilters))
          .run(focusSearch),
      ToggledView: ($, { draft }) => $.evolve({ viewing: draft }),
      ChangedView: ($, { view }) => {
        const { viewing, details: current } = $.model;
        const details = viewing?.details ?? current;

        const next = $.evolve({ viewing: null, details }).run(
          ...rememberDetails("library", { current, details }),
        );

        return Equal.equals(view, loadedValue($.queries.preferences)?.library ?? defaultLibraryView)
          ? next
          : next.run(
              Command.map(saveView($.queries.preferences, "library", view), (state) =>
                Message.FinishedSave({ state }),
              ),
            );
      },
      ToggledGroup: ($, { opened, older }) =>
        $.evolve({ older: (current) => older || current }).run(
          Command.map(SavePreference.make({ patch: { openLibraryProjects: opened } }), (state) =>
            Message.FinishedSave({ state }),
          ),
        ),
      ToggledOlder: ($, { older }) => $.evolve({ older }),
      FinishedSave: ($, { state }) => $.send(ToastProvider, viewSaveNotice("library", state)),
      RequestedMore: ($) => $.loadMore("items"),
      Read: ($, { refused }) => $.evolve({ refused }),
      Refined: ($) => $.evolve({ refined: true }),
      Retried: ($) => $.run(refreshLibrary.make({})),
      OpenedAdd: ($) => $.evolve({ adding: true, viewing: null }),
      ChangedActions: ($, { change }) => $.evolve({ actions: changedMenu(change) }),
      ClosedAdd: ($) => $.evolve({ adding: false }),
      Added: ($, { item }) =>
        $.evolve({ adding: false }).run(
          Router.push(
            AppRoute,
            AppRoute.LibraryItem({ params: { item }, search: openedFrom($.props.project) }),
          ).pipe(Command.asNoop),
        ),
      ChangedItemActions: ($, { change }) => $.evolve({ itemActions: changedMenu(change) }),
      Requested: ($, { request }) => {
        const answer = answerRequest($.props.owner, request);
        const cleared = $.send(ToastProvider, clearedResult);

        return answer === null
          ? cleared.evolve({ dialog: request })
          : cleared.run(Command.map(answer, (result) => Message.Finished(result)));
      },
      ClosedDialog: ($) => $.evolve({ dialog: null }),
      Finished: ($, result) => $.send(ToastProvider, announceResult(result)),
      FinishedDialog: ($, result) =>
        $.evolve({ dialog: null }).send(ToastProvider, announceResult(result)),
      Dragged: ($, { event }) => $.evolve({ drag: afterDrag(event) }),
      Dropped: ($, { id, list }) => {
        const next = $.evolve({ drag: null });
        const move = droppedAt(id, list);

        if (move === null) {
          return next;
        }

        const { item, project, folder } = move;
        const places = loadedPlaces($.queries.projects) ?? noPlaces;
        const { name } = projectOf(places, project);
        const to = project === item.project ? (folder ?? outsideFolders) : name;

        return next
          .send(ToastProvider, clearedResult)
          .run(
            Command.map(
              editItem(
                $.props.owner,
                { item: item.item, project, folder },
                `Moved ${item.title} to ${to}`,
              ),
              (result) => Message.Finished(result),
            ),
          );
      },
    },
    subscriptions: ({ props }) => [
      watchPhoneView("library", Message.Resized),
      props.shown &&
        props.project === null &&
        HtmlSubscription.shortcuts([{ key: "/", message: Message.RequestedSearch() }]),
    ],
    view: (h, { viewing, actions, refused, refined, adding, older, ...rest }) => {
      const { itemActions, dialog, drag, phone, details } = rest;
      const { overview, text, project } = h.props;
      const { search } = overview;
      const { preferences, projects, status: checked } = h.queries;
      const items = keepLoadedPages(h.queries.items, ({ next }) => next !== null);
      const loadedProjects = loadedPlaces(projects);
      const places = loadedProjects ?? noPlaces;
      const saved = loadedValue(preferences)?.library ?? defaultLibraryView;
      const { view, simple } = listingView(saved, { phone, details, viewing });
      const heading = project === null ? "h2" : "h3";
      const typed = typedText(text);
      const grouped = isGrouped(settled(h.props, h.queries.typed));
      const showsProjects = !grouped && onlyProject(search, project) === undefined;
      const editing = viewing?.view ?? saved;
      const showLayout = !phone || (viewing?.details ?? details);

      const edit = (next: LibraryView) => Message.ToggledView({ draft: editView(viewing, next) });

      const offers = (column: LibraryColumn) => showsProjects || column !== "project";

      const shownView = showsProjects
        ? view
        : { ...view, hiddenColumns: [...view.hiddenColumns, "project" as const] };

      const page = h.div.class(
        project === null
          ? "mx-auto w-full max-w-repositories flex-1 space-y-4 px-4 pt-4 pb-16 sm:px-8"
          : "space-y-4",
        clearsAppHeader,
        holdsLiftedRow(drag),
      );

      const listing = grouped ? h.queries.counts : items;
      const failure = refused ? new Denied() : failureOf(listing);

      const failed =
        failure !== undefined &&
        LoadFailed(h, {
          key: "failure",
          props: {
            message: describeFailure(failure, "load the Library"),
            waiting: listing.waiting,
          },
          onEmit: () => Message.Retried(),
        });

      if (failure?._tag === "Denied") {
        return page.children(failed);
      }

      const counts = loadedValue(h.queries.counts);
      const day = loadedValue(h.queries.day);
      const counted = describeCounts(counts, search, places, project);
      const list = AsyncResult.isSuccess(items) ? items.value : null;

      const shownList =
        list === null || counted.found === null
          ? list
          : itemsToShow(list, search, Math.min(counted.found, itemsPerPage));

      const loaded = grouped ? counts !== null && loadedValue(preferences) !== null : list !== null;

      const empty =
        loaded && (grouped ? counted.groups.length === 0 : shownList?.items.length === 0);

      const archivedRows = loadedValue(h.queries.archived);

      const archived = grouped
        ? archivedRows && countItems(foundRows(archivedRows, search, project))
        : (list?.pages[0]?.archived ?? null);

      const filters = libraryFilters({
        icons: loadedValue(h.queries.icons) ?? [],
        search,
        counts: counted,
        archived,
        places,
        project,
        onChange: (patch) => Message.Filtered({ patch }),
      });

      const narrowed = typed !== "" || isFiltered(filters);

      const more = shownList?.more ?? { _tag: "End" as const };
      const searching = typed !== "" && (h.queries.typed.waiting || items.waiting);
      const within = search.type === undefined ? "" : ` in ${typeNames[search.type]}`;

      const found = counted.found === null || searching ? null : plural(counted.found, "item");

      const status = loadedValue(checked);
      const unavailable = status?.unavailable ?? null;
      const available = unavailable === null;

      const visibleOptions = (next: LibraryView) =>
        !showLayout ? withOrder(saved, next) : phone ? { ...next, sidebar: saved.sidebar } : next;

      const changeView = (next: LibraryView) => Message.ChangedView({ view: visibleOptions(next) });

      const addButton = h.button
        .attr("type", "button")
        .disabled(!available)
        .class(addButtonClass)
        .on("click", Message.OpenedAdd());

      const showsPanel = view.sidebar && project === null;

      const projectChoices =
        loadedProjects && [...places.projects].map(([id, { name }]) => ({ id, name }));

      const frame = {
        id: "library-section",
        simple,
        heading: project === null ? "h3" : "h4",
      } as const;

      const waitingFor = {
        folders: counted.groups.flatMap(({ folders }) => folders),
        items: counted.found ?? 0,
      };

      const listed = (area: MenuArea<Message>) =>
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
                ? sectionItems(shownList.items, {
                    view,
                    day,
                    hasFolders: counted.hasFolders,
                    offersNoFolder: canLeaveFolder(onlyProject(search, project), drag),
                  })
                : [{ key: "items", title: null, items: shownList.items }],
              {
                ...frame,
                places,
                icons: loadedValue(h.queries.icons) ?? [],
                view: shownView,
                available,
                project,
                typed,
                menu: { area, drag },
                owner: h.props.owner,
                folderOf: onlyProject(search, project),
                ...(search.folders?.length && {
                  renamed: (folder, name) =>
                    Message.Filtered({
                      patch: {
                        folders: renamedFolders(search.folders, folder, name),
                      },
                    }),
                }),
              },
            ));

      const opened = loadedValue(preferences)?.openLibraryProjects ?? [];

      const groupList = (today: Day, headingArea: ProjectArea<Message>) => {
        const folds = foldOlder(counted.groups, today);

        const showsOlder =
          drag !== null ||
          (older ?? folds.older.some(({ key }) => opened.some((id) => groupKey(id) === key)));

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
            drag,
            area: headingArea(group.project),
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
                  "flex min-h-10.5 max-md:min-h-11 w-full items-center gap-2.5 rounded-xl border border-dashed border-line px-4 text-start text-sm font-medium text-ink-muted hover:bg-surface-raised hover:text-ink",
                )
                .children(
                  Icon(h, ChevronDown, "size-4 " + (showsOlder ? "" : "-rotate-90 rtl:rotate-90")),
                  plural(folds.older.length, "older project"),
                ),
            showsOlder && folds.older.map(band),
          );
      };

      const only = onlyProject(search, project);

      const otherProjects = (headingArea: ProjectArea<Message>) =>
        unlistedProjects(
          grouped ? counted.groups.map((group) => group.project) : only === undefined ? [] : [only],
          places,
        ).map((other) =>
          groupBand(
            h,
            { key: groupKey(other), project: other, items: 0, latest: null, folders: [] },
            {
              place: projectOf(places, other),
              body: null,
              onToggle: null,
              drag,
              area: headingArea(other),
            },
          ),
        );

      const results = (area: MenuArea<Message>, headingArea: ProjectArea<Message>) => [
        failed,
        failure === undefined &&
          !loaded &&
          (refined
            ? !searching && PanelLoading(h, "Loading the Library…")
            : project === null
              ? pageLoadingMark(h, "Hub")
              : paneLoadingMark(h, "Hub")),
        grouped && loaded && day !== null && groupList(day, headingArea),
        !grouped &&
          list !== null &&
          !empty &&
          (view.layout === "grid"
            ? h.div
                .key("grid")
                .attr("aria-busy", items.waiting ? "true" : undefined)
                .class("@container space-y-5")
                .children(listed(area))
            : h.section
                .key("list")
                .attrs({
                  "aria-labelledby": "library-items",
                  "aria-busy": items.waiting ? "true" : undefined,
                })
                .class("@container")
                .children(
                  libraryHeader(h, {
                    view: shownView,
                    heading,
                    defaultSort: defaultLibraryView.sort,
                    onSort: typed === "" ? (sort) => changeView({ ...saved, sort }) : null,
                  }),
                  h.div.class(drag === null ? sectionBody : unclippedBody).children(listed(area)),
                )),
        drag !== null &&
          h.div.key("other-projects").class("space-y-3").children(otherProjects(headingArea)),
        empty &&
          (narrowed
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
                  Button(h, {
                    className: "max-md:min-h-11",
                    onPress: Message.ShowedAll(),
                  }).children("Show all items"),
                )
            : h.div
                .key("empty")
                .class(emptyPanel)
                .children(
                  Icon(h, LibraryBig, "size-8"),
                  h[heading].class("text-lg font-semibold text-ink").children("No items yet"),
                  addButton.children(Icon(h, Plus), "Save item"),
                )),
        archived !== null &&
          archived > 0 &&
          (narrowed || empty) &&
          h.div
            .key("archived")
            .class("text-center")
            .children(
              Button(h, {
                tone: "quiet",
                className: "max-md:min-h-11",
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
                  "inline-flex min-h-9 max-md:min-h-11 items-center gap-2 rounded-md px-2.5 text-sm font-medium text-ink-muted hover:bg-surface-raised hover:text-ink",
                )
                .children(Icon(h, Trash2), "Trash"),
            ),
      ];

      return page.children(
        FilterBar(h, {
          key: "filters",
          shown: h.props.shown,
          status: { text: found, hint: null, note: null, searching },
          filters,
          onClear: Message.Filtered({ patch: noFilters }),
          search: overviewSearch(h, {
            shortcut: project === null,
            inputRef: searchRef,
            label: "Search the Library",
            value: Redacted.value(text),
            maxLength: longestTitle,
            onSearch: (value) => Message.Searched({ text: Redacted.make(value) }),
            onClear: Message.ClearedSearch(),
          }),
          actions: [
            LayoutButtons(h, {
              label: "Layout",
              choices: layouts,
              value: layoutOf(view),
              onChange: (layout) => changeView(withLayout(saved, layout)),
            }),
            DisplayOptions(h, {
              view: saved,
              ...(phone && { phoneDetails: details }),
              defaultView: visibleOptions(defaultLibraryView),
              columns: libraryTableColumns,
              columnTitle: "List columns",
              offers,
              layout:
                showLayout &&
                menuChoice(h, {
                  legend: "Layout",
                  className: "md:hidden",
                  choices: layouts,
                  value: layoutOf(editing),
                  onChange: (layout) => edit(withLayout(editing, layout)),
                }),
              order: [
                typed === "" &&
                  sortControl(h, {
                    sorts: sortable,
                    sort: editing.sort,
                    startsAscending: "title",
                    onChange: (sort) => edit({ ...editing, sort: sort ?? defaultLibraryView.sort }),
                  }),
              ],
              grouping: [
                typed === "" &&
                  menuChoice(h, {
                    legend: "Group by",
                    choices: sectionings.filter(
                      ({ value }) => value !== "folder" || counted.hasFolders,
                    ),
                    value: shownSections(editing, counted.hasFolders),
                    onChange: (sections) =>
                      edit({
                        ...editing,
                        sections,
                        sort:
                          sections === "date" && editing.sort.by !== "saved"
                            ? newestFirst
                            : editing.sort,
                      }),
                  }),
                typed === "" &&
                  h.p
                    .key("date-order")
                    .class("pb-1 text-xs text-ink-muted")
                    .children("Date groups need items sorted by Saved."),
                project === null &&
                  h.div.class(menuRow + " max-lg:hidden").children(
                    h.span.attr("aria-hidden", "true").children("Project panel"),
                    Switch(h, {
                      label: "Project panel",
                      checked: editing.sidebar,
                      onToggle: (sidebar) => edit({ ...editing, sidebar }),
                    }),
                  ),
              ],
              draft: viewing,
              onDraft: (draft) => Message.ToggledView({ draft }),
              onApply: changeView,
            }),
            addButton
              .key("add")
              .children(Icon(h, Plus), h.span.class("max-md:sr-only").children("Save item")),
          ],
        }),
        unavailable !== null && unavailableNotice(h, unavailable),
        RefreshNotice(h, {
          subject: "the Library",
          results: [h.queries.items, h.queries.counts],
          onRetry: Message.Retried(),
        }),
        h.div.key("panels").children(
          ProjectMenu(h, {
            search,
            projects: places.projects,
            open: actions,
            onChange: (change) => Message.ChangedActions({ change }),
            view: (areas) =>
              h.div
                .onMount(
                  TrackGroupDrag({ disabled: h.isRunning(EditItem), holdsPage: false }).pipe(
                    Mount.map((event) =>
                      event._tag === "Dropped"
                        ? Message.Dropped({ id: event.id, list: event.to.list })
                        : Message.Dragged({ event }),
                    ),
                  ),
                )
                .class(
                  "isolate",
                  showsPanel &&
                    "lg:grid lg:grid-cols-[15rem_minmax(0,1fr)] lg:items-start lg:gap-6",
                )
                .children(
                  showsPanel &&
                    projectPanel(h, {
                      search,
                      counted,
                      places,
                      area: areas.panel,
                      drag,
                    }),
                  ItemMenu(h, {
                    key: "items",
                    items: shownList?.items ?? [],
                    project,
                    available,
                    movable: loadedProjects !== null,
                    open: itemActions,
                    onChange: (change) => Message.ChangedItemActions({ change }),
                    send: (request) => Message.Requested({ request }),
                    view: (area) =>
                      h.div
                        .attr(Sortable.list, "results")
                        .class("space-y-4")
                        .onMount(keepRowFocus())
                        .children(results(area, areas.heading)),
                  }),
                ),
          }),
        ),
        dialog !== null &&
          itemDialog(h, {
            owner: h.props.owner,
            request: dialog,
            projects: projectChoices,
            onClose: Message.ClosedDialog(),
            onFinish: (result) => Message.FinishedDialog(result),
          }),
        adding &&
          AddItem(h, {
            key: "add-item",
            props: {
              owner: h.props.owner,
              largest: status?.maximumFileBytes ?? null,
              saving: Saving.New({
                project: onlyProject(search, project) ?? null,
                projects: projectChoices,
              }),
            },
            onEmit: {
              Closed: () => Message.ClosedAdd(),
              Added: (added) => Message.Added({ item: added.item }),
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
      EditItem.layer,
      ChangeArchive.layer,
      ChangeItem.layer,
    ]),
  );
