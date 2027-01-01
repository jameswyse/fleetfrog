import { Array as Arr, Equal, Redacted, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Mount, Router, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { Grid2x2, Grid3x3, Plus, FolderPlus, Upload } from "lucide";

import { AppRoute, libraryTrashHref } from "#/app/routes.ts";
import { loadedValue } from "#/rpc/keepLoaded.ts";
import { Button } from "#/ui/Button.ts";
import { clearsAppHeader } from "#/ui/clearsAppHeader.ts";
import { Icon } from "#/ui/Icon.ts";
import { Menu } from "#/ui/Menu.ts";
import { MenuItem } from "#/ui/MenuItem.ts";
import { notice } from "#/ui/notice.ts";
import { PageTabs } from "#/ui/PageTabs.ts";
import { SaveState } from "#/ui/SaveState.ts";
import { ProjectId } from "@fleetfrog/protocol/domain/history";
import { defaultLibraryView, LibraryView } from "@fleetfrog/protocol/domain/preferences";
import { longestTitle, LibrarySort, LibraryTarget } from "@fleetfrog/protocol/library/libraryItem";

import { FilterBar } from "../overview/filters/FilterBar.ts";
import { isFiltered } from "../overview/filters/pageFilters.ts";
import { LayoutButtons, rowHeights } from "../overview/LayoutButtons.ts";
import {
  addButtonClass,
  menuChoice,
  sortControl,
  DisplayOptions,
} from "../overview/overviewMenus.ts";
import {
  focusToolbarSearch,
  overviewSearch,
  toolbarSearch,
  type OverviewSearch,
} from "../overview/overviewSearch.ts";
import { PhoneView, rememberDetails, watchPhoneView } from "../overview/phoneDetails.ts";
import { editView, preview, viewDraft, type ViewDraft } from "../overview/ViewDialog.ts";
import { CurrentPreferences } from "../preferences/PreferencesService.ts";
import { SavePreference, saveView } from "../preferences/SavePreference.ts";
import { viewSaveNotice } from "../preferences/viewSaveNotice.ts";
import { openedFrom } from "../projects/openedFrom.ts";
import { LiveProjects } from "../projects/projectCommands.ts";
import { inProject, loadedPlaces, noPlaces, noText, settled } from "../sessions/sessionList.ts";
import { SearchText, Today, TypedText } from "../sessions/sessionQueries.ts";
import { AddItem, Saving } from "./adding/AddItem.ts";
import { Choice } from "./adding/chosenFiles.ts";
import { ArchiveItemDialog } from "./archive/ArchiveItemDialog.ts";
import { builtInFolders } from "./browse/builtInFolders.ts";
import { Collection, Scope, folderSort } from "./browse/Collection.ts";
import { Drop, trackDrops } from "./browse/drag.ts";
import { EditEntry, UndoEdit } from "./browse/EditEntry.ts";
import { Entry, Request } from "./browse/entry.ts";
import { listColumns, shelfDates, sorts } from "./browse/entryRow.ts";
import { builtInHeader, FolderHeader, folderAncestors } from "./browse/FolderHeader.ts";
import { Destination, keptAncestor } from "./browse/location.ts";
import { RestoreTarget, Change, Organize, Outcome, Confirmation } from "./browse/organize.ts";
import { RestoreLocation } from "./browse/RestoreLocation.ts";
import {
  PrepareFolder,
  Authors,
  OpenEntry,
  FolderPage,
  Folders,
  Found,
  Recent,
} from "./browse/treeQueries.ts";
import { UndoMove } from "./browse/UndoMove.ts";
import { copyItemLink, announceResult, ItemResult } from "./itemRequests.ts";
import { libraryFilters, LibraryPatch, noFilters } from "./libraryFilters.ts";
import { newestFirst, typedArgs } from "./libraryListing.ts";
import { ReadStatus, ReadTrash, typedText } from "./libraryQueries.ts";
import { libraryFilter, shelfOf } from "./libraryView.ts";
import { TrashList } from "./trash/TrashList.ts";
import { unavailableNotice } from "./unavailableNotice.ts";

const LibraryRoute = AppRoute.subset(["Library"]);

const Events = UiSchema.TaggedEnum({
  Searched: { text: SearchText },
  Narrowed: { search: LibraryPatch },
});

const feedback = notice("library-change");
const Edit = Schema.Struct({ entry: Schema.NullOr(Entry), place: Destination });
const Uploading = Schema.Struct({ place: Destination, choice: Schema.NullOr(Choice) });

const Message = UiSchema.TaggedEnum({
  GridLoaded: { directory: Schema.NullOr(Entry) },
  EnteredGrid: { keep: Schema.Boolean },
  Searched: { text: SearchText },
  Resized: PhoneView.fields,
  Toggled: { id: Schema.String },
  FocusSearch: {},
  ClearedSearch: {},
  Filtered: { patch: LibraryPatch },
  ShowedAll: {},
  ToggledView: { draft: viewDraft(LibraryView) },

  ChangedView: { view: LibraryView },
  FinishedSave: { state: SaveState },
  Requested: { request: Request },
  Menu: { open: Schema.Boolean },
  Create: {},
  OpenedAdd: {},
  ClosedAdd: {},
  Dropped: { drop: Drop },
  Copied: ItemResult.fields,
  Finished: { result: Outcome, moved: Schema.Boolean },
  Edited: { undo: Schema.NullOr(UndoEdit) },
  ClosedUndo: {},
  Confirm: {},
  Dismissed: {},
  Added: { item: LibraryTarget.fields.item },
});
type Message = typeof Message.Type;

const searchRef = Html.ref("Project library search", "input");
const focusSearch = HtmlCommand.focus(searchRef, () => Component.noop);

const narrowTo = (search: LibraryPatch) => Events.Narrowed({ search });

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

const clearedFilters = (search: typeof LibraryRoute.Type.search, project: string | null) => ({
  ...noFilters,
  ...(project === null && shelfOf(search) === "archive" && { archived: true as const }),
});

function withFolderColumns(view: LibraryView): LibraryView {
  return {
    ...view,
    hiddenColumns: view.folderHiddenColumns ?? [
      "project",
      "machine",
      "files",
      "size",
      "created",
      ...view.hiddenColumns.filter((column) => column === "version" || column === "saved"),
    ],
  };
}

function listingView(
  saved: LibraryView,
  { phone, details, viewing }: typeof PhoneView.Type & { viewing: ViewDraft<LibraryView> },
) {
  const view = preview(viewing) ?? saved;
  const simple = phone && !(viewing?.preview ? (viewing.details ?? details) : details);

  return { simple, view: simple ? withLayout(withOrder(saved, view), "compact") : view };
}

function locationOf(
  { overview: { search }, project }: { overview: typeof LibraryRoute.Type; project: string | null },
  places: ReturnType<typeof loadedPlaces>,
) {
  const selected = project ?? (search.projects?.length === 1 ? search.projects[0] : null);

  return search.directory
    ? { folder: search.directory }
    : selected && (!places || places.projects.has(selected))
      ? { project: selected }
      : null;
}

export const LibraryOverview = Html.component({
  name: "LibraryOverview",
  props: Schema.Struct({
    owner: Schema.String,
    overview: LibraryRoute,
    shown: Schema.Boolean,
    openItem: Schema.optionalKey(Schema.String),
    preview: Schema.optionalKey(Schema.Boolean),
    file: Schema.optionalKey(Schema.String),
    download: Schema.optionalKey(Schema.NullOr(Schema.String)),
    text: SearchText,
    project: Schema.NullOr(ProjectId),
  }),
  model: Schema.Struct({
    ...PhoneView.fields,
    viewing: viewDraft(LibraryView),
    shelfSort: LibrarySort,
    grid: Schema.NullOr(
      Schema.Struct({ directory: Schema.NullOr(Entry), projects: Schema.Boolean }),
    ),

    adding: Schema.NullOr(Uploading),
    edit: Schema.NullOr(Edit),
    archiving: Schema.NullOr(Entry),
    restore: Schema.NullOr(RestoreTarget),
    menu: Schema.Boolean,
    drag: Schema.NullOr(Entry),
    dragging: Schema.Boolean,
    expanded: Schema.Array(Schema.String),
    confirmation: Schema.NullOr(Confirmation),
    undo: Schema.NullOr(UndoEdit),
  }),
  message: Message,
  events: Events,
  reads: { toasts: { provider: ToastProvider, optional: true } },
  queries: {
    gridPage: {
      query: FolderPage,
      dropPrevious: true,
      onChange: (result) =>
        AsyncResult.isSuccess(result)
          ? Message.GridLoaded({ directory: result.value.folder })
          : undefined,
      args: ({
        props: {
          owner,
          overview: { search },
          preview: showingPreview,
        },
        queries: { preferences },
        model,
      }) => {
        const { view } = listingView(
          loadedValue(preferences)?.library ?? defaultLibraryView,
          model,
        );

        return !showingPreview &&
          view.layout === "grid" &&
          (search.directory || search.browse === "folders")
          ? {
              owner,
              sort: folderSort(view),
              ...(search.directory && {
                in: { folder: search.directory },
                archived: false,
                keptTogetherAsFiles: true as const,
              }),
            }
          : undefined;
      },
    },
    directory: {
      query: OpenEntry,
      dropPrevious: true,
      args: ({
        props: {
          owner,
          overview: { search },
        },
      }) => (search.directory ? { owner, id: search.directory } : undefined),
    },
    ancestors: {
      query: Folders,
      args: ({
        props: {
          owner,
          overview: { search },
        },
      }) => (search.browse || search.directory ? { owner } : undefined),
    },
    authors: { query: Authors, args: ({ props }) => ({ owner: props.owner }) },
    projects: { query: LiveProjects, args: ({ props }) => ({ owner: props.owner }) },

    day: { query: Today, args: () => ({}) },
    preferences: { query: CurrentPreferences, args: () => ({}) },
    status: { query: ReadStatus, args: ({ props }) => ({ owner: props.owner }) },
    typed: { query: TypedText, debounce: "250 millis", args: ({ props }) => typedArgs(props) },
  },
})
  .make({
    init: ({ props }) => ({
      phone: false,
      details: false,
      viewing: null,
      shelfSort: newestFirst,
      grid:
        props.overview.search.browse === "projects" ? { projects: true, directory: null } : null,
      adding: null,
      edit: null,
      archiving: null,
      restore: null,
      menu: false,
      drag: null,
      dragging: false,
      expanded: [],
      confirmation: null,
      undo: null,
    }),
    onPropsChange: (props, previous) => {
      const { search } = props.overview;

      if (
        props.shown &&
        search.directory &&
        previous.openItem === search.directory &&
        Redacted.value(props.text) !== ""
      ) {
        return Message.FocusSearch();
      }

      const { browse, directory, ...filters } = previous.overview.search;

      if (
        search.directory === directory &&
        search.browse === browse &&
        props.shown === previous.shown
      ) {
        return undefined;
      }

      return Message.EnteredGrid({
        keep:
          previous.shown && typedText(previous.text) === "" && Object.keys(filters).length === 0,
      });
    },
    update: {
      EnteredGrid: ($, { keep }) => {
        const { search } = $.props.overview;

        if (!search.directory && search.browse !== "folders") {
          return $.evolve({
            grid: search.browse === "projects" ? { directory: null, projects: true } : null,
          });
        }

        const page = loadedValue($.queries.gridPage);

        return page && page.folder?.id === search.directory
          ? $.evolve({ grid: { directory: page.folder, projects: false } })
          : keep
            ? $
            : $.evolve({ grid: null });
      },
      GridLoaded: ($, { directory }) => $.evolve({ grid: { directory, projects: false } }),
      FocusSearch: ($) =>
        $.evolve({ grid: null }).run($.props.project === null ? focusToolbarSearch : focusSearch),
      Resized: ($, { phone, details }) => $.evolve({ phone, details }),
      Searched: ($, { text }) => $.emit(Events.Searched({ text })),
      Toggled: ($, { id }) =>
        $.evolve({
          expanded: (ids) => (ids.includes(id) ? ids.filter((i) => i !== id) : [...ids, id]),
        }),
      ClearedSearch: ($) => {
        const cleared = $.emit(Events.Searched({ text: noText }));

        return $.props.project === null ? cleared : cleared.run(focusSearch);
      },
      Filtered: ($, { patch }) => $.emit(narrowTo(patch)),
      ShowedAll: ($) =>
        $.emit(Events.Searched({ text: noText }))
          .emit(narrowTo(clearedFilters($.props.overview.search, $.props.project)))
          .run($.props.project === null ? focusToolbarSearch : focusSearch),
      ToggledView: ($, { draft }) => $.evolve({ viewing: draft }),
      ChangedView: ($, { view }) => {
        const { viewing, details: current } = $.model;
        const details = viewing?.details ?? current;
        const stored = loadedValue($.queries.preferences)?.library ?? defaultLibraryView;
        const onShelf = $.props.project === null && shelfOf($.props.overview.search) !== null;
        const kept = onShelf ? { ...view, sort: stored.sort } : view;

        const next = $.evolve({
          viewing: null,
          details,
          ...(onShelf && { shelfSort: view.sort }),
        }).run(...rememberDetails("library", { current, details }));

        return Equal.equals(kept, stored)
          ? next
          : next.run(
              Command.map(saveView($.queries.preferences, "library", kept), (state) =>
                Message.FinishedSave({ state }),
              ),
            );
      },
      FinishedSave: ($, { state }) => $.send(ToastProvider, viewSaveNotice("library", state)),

      Requested: ($, { request: { action, entry } }) => {
        const { id, parent } = entry;
        const place = parent ? { folder: parent } : null;

        switch (action) {
          case "Lift":
            return $.evolve({ drag: entry });
          case "Copy":
            return $.run(
              Command.map(
                copyItemLink.make({ href: AppRoute.LibraryItem.href({ params: { item: id } }) }),
                (result) => Message.Copied(result),
              ),
            );
          case "Edit":
            return $.evolve({ edit: { entry, place } });
          case "Create":
            return $.evolve({ edit: { entry: null, place: { folder: id } } });
          case "Upload":
            return $.evolve({ adding: { place: { folder: id }, choice: null } });
          case "Archive":
            return $.evolve({ archiving: entry });
          case "Pin":
          case "Restore":
          case "Trash":
            break;
        }

        return $.run(
          Command.map(
            Organize.make({
              owner: $.props.owner,
              action: Change.Apply({
                steps: [
                  action === "Pin"
                    ? { _tag: "Pin", id, pinned: !entry.pinned }
                    : action === "Trash"
                      ? { _tag: "Trash", id }
                      : { _tag: "Unarchive", id },
                ],
              }),
            }),
            (result) => Message.Finished({ result, moved: false }),
          ),
        );
      },
      Dropped: ($, { drop }) => {
        const entry = $.model.drag;

        switch (drop._tag) {
          case "Started":
            return $.evolve({ dragging: true });
          case "Ended":
            return $.evolve({ drag: null, dragging: false });
          case "Unreadable":
            return $.send(
              ToastProvider,
              feedback.failed("Couldn't read the files. Choose them again."),
            );
          case "Uploaded":
            return $.evolve({
              adding: {
                choice: drop.choice,
                place: drop.to ?? locationOf($.props, loadedPlaces($.queries.projects)),
              },
            });

          case "Moved":
            break;
        }

        if (!entry) {
          return $.model;
        }

        const to = drop.to ?? locationOf($.props, loadedPlaces($.queries.projects));

        if (!to && !entry.folder) {
          return $.evolve({
            edit: { entry, place: entry.parent ? { folder: entry.parent } : null },
          });
        }

        return $.run(
          Command.map(
            Organize.make({
              owner: $.props.owner,
              action: Change.Apply({ steps: [{ _tag: "Move", id: entry.id, to }] }),
            }),
            (result) => Message.Finished({ result, moved: true }),
          ),
        );
      },
      Copied: ($, result) => $.send(ToastProvider, announceResult(result)),
      Finished: ($, { result, moved }) => {
        if (result._tag === "Confirm") {
          return $.evolve({ confirmation: result });
        }

        if (result._tag === "Failed") {
          if (result.restore) {
            return $.evolve({ restore: result.restore });
          }

          return $.send(ToastProvider, feedback.failed(result.problem));
        }

        return moved ? $.evolve({ undo: { change: result.change, combined: false } }) : $.model;
      },
      Edited: ($, { undo }) => $.evolve({ edit: null, undo }),
      Confirm: ($) => {
        const approval = $.model.confirmation;

        if (!approval) {
          return $.model;
        }

        const { action, readers } = approval;

        return $.evolve({ confirmation: null }).run(
          Command.map(
            Organize.make({ owner: $.props.owner, action, accepted: readers }),
            (result) => Message.Finished({ result, moved: action._tag === "Apply" }),
          ),
        );
      },
      Dismissed: ($) => $.evolve({ confirmation: null }),
      ClosedUndo: ($) => $.evolve({ undo: null }),
      Menu: ($, { open }) => $.evolve({ menu: open }),
      Create: ($) =>
        $.evolve({
          menu: false,
          edit: { entry: null, place: locationOf($.props, loadedPlaces($.queries.projects)) },
        }),
      OpenedAdd: ($) =>
        $.evolve({
          adding: { place: locationOf($.props, loadedPlaces($.queries.projects)), choice: null },
          menu: false,
          viewing: null,
        }),
      ClosedAdd: ($) => $.evolve({ adding: null, edit: null, archiving: null, restore: null }),
      Added: ($, { item }) =>
        $.evolve({ adding: null }).run(
          Router.push(
            AppRoute,
            AppRoute.LibraryItem({ params: { item }, search: openedFrom($.props.project) }),
          ).pipe(Command.asNoop),
        ),
    },
    subscriptions: () => [watchPhoneView("library", Message.Resized)],

    view: (
      h,
      {
        viewing,
        shelfSort,
        grid: last,
        phone,
        details,
        adding,
        edit: editingEntry,
        archiving,
        restore,
        menu,
        dragging,
        expanded,
        undo,
        confirmation,
      },
    ) => {
      const {
        overview: { search },
        owner,
        project,
        text,
      } = h.props;

      const { projects, preferences } = h.queries;
      const places = loadedPlaces(projects) ?? noPlaces;
      const stored = loadedValue(preferences)?.library ?? defaultLibraryView;
      const shelf = project === null ? shelfOf(search) : null;
      const saved = shelf ? { ...stored, sort: shelfSort } : stored;
      const { view } = listingView(saved, { viewing, phone, details });
      const showLayout = !phone || (viewing?.details ?? details);
      const edit = (next: LibraryView) => Message.ToggledView({ draft: editView(viewing, next) });

      const changeView = (next: LibraryView) =>
        Message.ChangedView({ view: showLayout ? next : withOrder(saved, next) });

      const day = loadedValue(h.queries.day);
      const status = loadedValue(h.queries.status);
      const unavailable = status?.unavailable ?? null;

      const filters = libraryFilters({
        search,
        authors: loadedValue(h.queries.authors) ?? [],
        places,
        project,
        trash: shelf === "trash",
        onChange: (patch) => Message.Filtered({ patch }),
      });

      const typed = settled(h.props, h.queries.typed).text;
      const searching = h.queries.typed.waiting;
      const ancestors = loadedValue(h.queries.ancestors);

      const directoryId = search.directory;
      const place = directoryId ? { folder: directoryId } : project ? { project } : null;

      const narrowed = typedText(typed) !== "" || isFiltered(filters);
      const filtered = narrowed || search.archived;

      const gridPage = h.queries.gridPage;
      const loading = AsyncResult.isInitial(gridPage) && gridPage.waiting;

      const pending =
        loading && !filtered && last && (last.directory?.id !== search.directory || last.projects);

      const opened = pending ? null : loadedValue(h.queries.directory);

      const canDownload = !directoryId || Boolean(opened && !opened.trashedAt);

      const previousDirectory =
        pending || last?.directory?.id === search.directory ? last?.directory : null;

      const directory = loading
        ? previousDirectory
        : (loadedValue(gridPage)?.folder ?? opened?.entry);

      const visiblePlace = pending
        ? last.directory
          ? { folder: last.directory.id }
          : null
        : place;

      const insideKept =
        keptAncestor(ancestors ?? [], pending ? last.directory?.id : directoryId) !== null;

      const projectsOnly = !shelf && (pending ? last.projects : search.browse === "projects");

      const order = typedText(typed) === "" && { sort: folderSort(view) };

      const library = visiblePlace
        ? Scope.Folder({ place: visiblePlace, archived: false })
        : pending || search.browse
          ? Scope.Root({ projects: projectsOnly })
          : Scope.Recent();

      const base =
        shelf === "archive"
          ? Scope.Search({ text: noText, filter: { archived: true, sort: folderSort(view) } })
          : library;

      const tree = !filtered && !shelf && base._tag !== "Recent";
      const folderView = tree && !viewing?.preview ? withFolderColumns(view) : view;
      const editing = viewing?.view ?? (tree ? withFolderColumns(saved) : saved);

      const scope =
        filtered && day && (shelf !== "archive" || narrowed)
          ? Scope.Search({
              text: typed,
              filter: {
                ...libraryFilter(inProject(search, project), day),
                ...(search.authors &&
                  Arr.isReadonlyArrayNonEmpty(search.authors) && { authors: search.authors }),
                ...(place && { in: place }),
                ...(search.pinned && { pinned: true }),
                ...(shelf && order),
              },
            })
          : base;

      const page = h.div
        .attr("aria-busy", pending ? "true" : undefined)
        .onMount(trackDrops({}).pipe(Mount.map((drop) => Message.Dropped({ drop }))))
        .class(
          project === null
            ? "mx-auto w-full max-w-repositories space-y-3 px-4 pt-1 max-xs:px-3 sm:px-8"
            : "space-y-3",
          h.props.preview ? "pb-3" : "flex-1 pb-16",
          clearsAppHeader,
        );

      const folders = Boolean(search.browse || search.directory || shelf);

      const navigation =
        project === null &&
        h.div.class("pb-px").children(
          PageTabs(h, {
            label: "Library",
            tabs: [
              { label: "Recent", href: AppRoute.Library.href(), current: !folders },
              {
                label: "Folders",
                href: AppRoute.Library.href({ search: { browse: "folders" } }),
                current: folders,
              },
            ],
          }),
        );

      const searchLabel = search.directory
        ? "Search this folder"
        : shelf && `Search ${builtInFolders[shelf].name}`;

      const searchOptions: OverviewSearch<Message> = {
        shortcut: project === null,
        inputRef: searchRef,
        label: searchLabel ?? "Search the Library",
        ...(searchLabel && { placeholder: searchLabel }),
        value: Redacted.value(text),
        maxLength: longestTitle,
        onSearch: (value) => Message.Searched({ text: Redacted.make(value) }),
        onClear: Message.ClearedSearch(),
      };

      const projectChoices = [...places.projects].map(([id, { name }]) => ({ id, name }));

      return page.children(
        navigation,
        projectsOnly && !visiblePlace && builtInHeader(h, "projects"),
        shelf && builtInHeader(h, shelf),
        directory?.folder &&
          h.div.attr("inert", pending ? "" : undefined).children(
            FolderHeader(h, {
              key: directory.id,
              props: {
                entry: directory,
                ancestors: folderAncestors(directory, ancestors, {
                  trashed: Boolean(opened?.trashedAt),
                }),
                preview: Boolean(h.props.preview),
                trashed: Boolean(opened?.trashedAt),
                canDownload,
                file: h.props.file ?? null,
                draft: opened?.draft ?? null,
                download: h.props.download ?? null,
              },
              onEmit: (event) => event,
            }),
          ),
        FilterBar(h, {
          toolbar: project === null,
          key: "filters",
          shown: h.props.shown,
          status: { text: null, hint: null, note: null, searching },
          filters,
          onClear: Message.Filtered({ patch: clearedFilters(search, project) }),
          search:
            project === null
              ? toolbarSearch(h, { ...searchOptions, shown: h.props.shown })
              : overviewSearch(h, searchOptions),
          actions: [
            LayoutButtons(h, {
              label: "Layout",
              choices: layouts,
              value: layoutOf(view),
              onChange: (layout) => changeView(withLayout(saved, layout)),
            }),
            DisplayOptions(h, {
              view: tree ? withFolderColumns(saved) : saved,
              ...(phone && { phoneDetails: details }),
              defaultView: tree
                ? withFolderColumns(defaultLibraryView)
                : shelf
                  ? { ...defaultLibraryView, sort: newestFirst }
                  : defaultLibraryView,
              columns: listColumns(!tree, shelf ?? undefined),
              offers: (column) =>
                shelf === "trash"
                  ? column !== "machine" && column !== "created"
                  : !tree || !projectsOnly || column !== "size",
              columnTitle: tree ? "Folder list columns" : "List columns",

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
                (tree || shelf === "trash" || (shelf && order)) &&
                  sortControl(h, {
                    sorts: shelf
                      ? sorts.map((sort) =>
                          sort.by === "saved" ? { ...sort, label: shelfDates[shelf] } : sort,
                        )
                      : projectsOnly
                        ? sorts.filter(({ by }) => by !== "size")
                        : sorts,
                    sort:
                      editing.sort.by === "files"
                        ? { ...editing.sort, by: "saved" }
                        : projectsOnly && editing.sort.by === "size"
                          ? defaultLibraryView.sort
                          : editing.sort,
                    startsAscending: "title",
                    onChange: (sort) =>
                      edit({
                        ...editing,
                        sort: sort ?? (shelf ? newestFirst : defaultLibraryView.sort),
                      }),
                  }),
              ],
              draft: viewing,
              onDraft: (draft) => Message.ToggledView({ draft }),
              onApply: (next) =>
                changeView(
                  tree
                    ? {
                        ...next,
                        hiddenColumns: saved.hiddenColumns,
                        folderHiddenColumns: next.hiddenColumns,
                      }
                    : next,
                ),
            }),
            !shelf &&
              !opened?.trashedAt &&
              Menu(h, {
                key: "add",
                label: "Add",
                open: menu,
                onOpenChange: (open) => Message.Menu({ open }),
                triggerClass: addButtonClass,
                trigger: [Icon(h, Plus), h.span.class("max-md:sr-only").children("Add")],
                content: [
                  MenuItem(h, Upload, "Upload files", Message.OpenedAdd()),
                  MenuItem(h, FolderPlus, "New folder", Message.Create()),
                ],
              }),
          ],
        }),
        unavailable !== null && unavailableNotice(h, unavailable),

        opened?.trashedAt &&
          h.p
            .attr("role", "status")
            .class("text-sm")
            .children(
              "This folder is in the Trash. ",
              h.a
                .attr("href", libraryTrashHref)
                .class("text-accent-text underline")
                .children("Open Trash"),
            ),
        confirmation &&
          h.div
            .class(
              "sticky top-16 z-10 flex flex-wrap items-center gap-2 rounded-md bg-surface px-4 py-2 text-sm shadow-sm",
            )
            .children(
              h.span.attr("role", "status").children(confirmation.message),
              Button(h, { onPress: Message.Confirm() }).children("Move and share"),
              Button(h, { tone: "quiet", onPress: Message.Dismissed() }).children("Cancel"),
            ),
        undo &&
          UndoMove(h, {
            key: undo.change,
            props: { owner, undo: undo.change, combined: undo.combined, projects: projectChoices },
            onEmit: () => Message.ClosedUndo(),
          }),
        editingEntry &&
          EditEntry(h, {
            key: "edit",
            props: { owner, ...editingEntry, projects: projectChoices },
            onEmit: {
              Closed: () => Message.ClosedAdd(),
              Saved: (savedEdit) => Message.Edited({ undo: savedEdit.undo }),
            },
          }),
        restore &&
          RestoreLocation(h, {
            key: "restore",
            props: { owner, target: restore },
            onEmit: () => Message.ClosedAdd(),
          }),
        archiving &&
          ArchiveItemDialog(h, {
            key: "archive",
            props: {
              owner,
              item: archiving.id,
              subject: archiving.name,
              folder: Boolean(archiving.folder),
            },
            onEmit: () => Message.ClosedAdd(),
          }),
        !h.props.preview &&
          h.div.class("relative").children(
            pending &&
              h.span
                .attr("role", "status")
                .class(
                  "library-wait absolute inset-x-0 top-3 z-10 mx-auto w-fit rounded-md bg-surface px-3 py-1 text-sm shadow-sm",
                )
                .children("Opening folder…"),
            h.div.attr("inert", pending ? "" : undefined).children(
              shelf === "trash"
                ? TrashList(h, {
                    key: "trash",
                    props: {
                      owner,
                      view,
                      filter: {
                        text,
                        ...(search.type && { type: search.type }),
                        ...(search.projects && { projects: search.projects }),
                      },
                    },
                    onEmit: {
                      Sorted: ({ sort }) => changeView({ ...saved, sort }),
                      Cleared: () => Message.ShowedAll(),
                    },
                  })
                : Collection(h, {
                    key: shelf ?? JSON.stringify(base),
                    props: {
                      owner,
                      scope,
                      base,
                      project,
                      view: folderView,
                      after: null,
                      depth: 0,
                      dragging,
                      expanded,
                      fullName: insideKept,
                      canDownload,
                      ...(shelf && { shelf }),
                    },
                    onEmit: {
                      Toggled: ({ id }) => Message.Toggled({ id }),
                      Sorted: ({ sort }) => changeView({ ...saved, sort }),
                      Archived: () => Message.Filtered({ patch: { archived: true } }),
                      Cleared: () => Message.ShowedAll(),
                      Requested: ({ request }) => Message.Requested({ request }),
                    },
                  }),
            ),
          ),
        adding &&
          AddItem(h, {
            key: "add-item",
            props: {
              owner: h.props.owner,
              largest: status?.maximumFileBytes ?? null,
              saving: Saving.New({
                ...adding,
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

      Organize.layer,
      OpenEntry.layer,
      Authors.layer,
      ReadStatus.layer,
      Recent.layer,
      FolderPage.layer,
      PrepareFolder.layer,
      Folders.layer,
      Found.layer,
      ReadTrash.layer,
    ]),
  );
