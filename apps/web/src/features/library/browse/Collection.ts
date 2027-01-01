import { Equal, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Mount, UiSchema, type View } from "effect/ui";
import { Html } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { Archive, ArrowDownWideNarrow, ArrowUpNarrowWide, Folder, FolderOpen } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { MachineIcons } from "#/rpc/Hub.ts";
import { isOutdated, keepLoaded, loadedValue } from "#/rpc/keepLoaded.ts";
import { Button } from "#/ui/Button.ts";
import {
  changedMenu,
  openInNewTab,
  ContextMenu,
  ContextMenuChange,
  OpenContextMenu,
  type MenuArea,
  type MenuSections,
} from "#/ui/ContextMenu.ts";
import { Icon } from "#/ui/Icon.ts";
import { keepRowFocus } from "#/ui/keepRowFocus.ts";
import { PanelLoading } from "#/ui/Loading.ts";
import { notice } from "#/ui/notice.ts";
import { plural } from "#/ui/plural.ts";
import { RefreshNotice } from "#/ui/RefreshNotice.ts";
import { addDays } from "@fleetfrog/protocol/domain/calendarDay";
import { LibraryView } from "@fleetfrog/protocol/domain/preferences";
import {
  EntryCursor,
  LibraryPlace,
  LibraryFolderPage,
  LibraryTreeRead,
  type LibraryRecent,
} from "@fleetfrog/protocol/library/libraryEntries";
import { LibrarySort } from "@fleetfrog/protocol/library/libraryItem";

import { LoadFailed } from "../../overview/LoadFailed.ts";
import { LiveProjects } from "../../projects/projectCommands.ts";
import { failureOf } from "../../sessions/sessionFailure.ts";
import { loadedPlaces, noPlaces, noText } from "../../sessions/sessionList.ts";
import { SearchText, Today } from "../../sessions/sessionQueries.ts";
import { dayOf } from "../../sessions/sessionsView.ts";
import { describeFailure } from "../libraryFailure.ts";
import { ReadTrash, typedText } from "../libraryQueries.ts";
import { LoadedLater, OpenLibraryList, RecentOrder } from "../OpenLibraryList.ts";
import { builtInEntry, builtInFolder } from "./builtInFolders.ts";
import { dragSource } from "./drag.ts";
import { Entry, Request, projectFolder } from "./entry.ts";
import { entryListHeader } from "./entryListHeader.ts";
import { entryMenu, openProject } from "./entryMenu.ts";
import { entryRow, sorts, treeRowSpacing } from "./entryRow.ts";
import { listFrame, listLayout } from "./listLayout.ts";
import { actionButtons, nearEnd } from "./mounts.ts";
import { FolderPage, Folders, Found, Recent, PrepareFolder, retryTree } from "./treeQueries.ts";

import type { ClientError } from "#/rpc/OwnerClient.ts";

export const Scope = UiSchema.TaggedEnum({
  Recent: {},
  Root: { projects: Schema.Boolean },
  Folder: { place: LibraryPlace, archived: Schema.Boolean },
  Search: { filter: LibraryTreeRead.Search, text: SearchText },
});

const Props = Schema.Struct({
  owner: Schema.String,
  view: LibraryView,
  project: Schema.NullOr(Schema.String),
  scope: Scope,
  base: Schema.optionalKey(Scope),
  shelf: Schema.optionalKey(Schema.Literal("archive")),
  fullName: Schema.optionalKey(Schema.Boolean),
  canDownload: Schema.Boolean,
  after: Schema.NullOr(EntryCursor),
  depth: Schema.Int,
  dragging: Schema.Boolean,
  expanded: Schema.Array(Schema.String),
  outdatedAbove: Schema.optionalKey(Schema.Boolean),
  page: Schema.optionalKey(Schema.Int),
});
type Props = typeof Props.Type;

const Events = UiSchema.TaggedEnum({
  Toggled: { id: Schema.String },
  Requested: { request: Request },
  Archived: {},
  Sorted: { sort: LibrarySort },
  Cleared: {},
});

const Message = UiSchema.TaggedEnum({
  Requested: { request: Request },
  Archived: {},
  Sorted: { sort: LibrarySort },
  Cleared: {},
  Toggled: { id: Schema.String },
  Menu: { change: ContextMenuChange },
  More: {},
  MoreGrid: { cursors: Schema.Array(EntryCursor) },
  GridUpdated: {},
  Prepare: { id: Schema.String, place: LibraryPlace, preview: Schema.Boolean },
  Ready: { id: Schema.String, problem: Schema.NullOr(Schema.String) },
  Loaded: { page: LibraryFolderPage },
  Ordered: { ids: Schema.Array(Schema.String) },
  Retry: {},
});
type Message = typeof Message.Type;

type Content = View.Content<
  Message,
  | FolderPage
  | Folders
  | Found
  | LiveProjects
  | Recent
  | Today
  | PrepareFolder
  | MachineIcons
  | ReadTrash
>;

export const folderSort = ({ sort }: LibraryView) => ({
  by: ({ title: "name", size: "size", saved: "changed", files: "changed" } as const)[sort.by],
  descending: sort.descending,
});

const listsShelves = ({ project, scope, base, after, depth }: Props) => {
  const source = base ?? scope;

  return project === null && !after && !depth && source._tag === "Root" && !source.projects;
};

const sameCursor = (a: EntryCursor, b: EntryCursor) =>
  a.id === b.id && a.rank === b.rank && a.key === b.key;

const listKey = ({ scope, base, view }: Props) =>
  JSON.stringify([base ?? scope, folderSort(view), view.layout]);

const pagesBefore = (
  props: Props,
  list: { readonly laterPages: Readonly<Record<string, number>> } | undefined,
) => list?.laterPages[listKey(props)] ?? 0;

type GridPage<E> = {
  readonly args: { readonly after?: EntryCursor };
  readonly result: AsyncResult.AsyncResult<typeof LibraryFolderPage.Type, E>;
};

function gridListing<E extends { readonly _tag: string }>(
  first: typeof LibraryFolderPage.Type | null,
  pages: readonly GridPage<E>[],
) {
  let next = first?.next ?? null;
  const cursors: EntryCursor[] = [];
  const entries: Entry[] = [];
  const results: GridPage<E>["result"][] = [];
  let loading = false;

  for (const { args, result: latest } of pages) {
    const result = keepLoaded(latest);

    if (!next || !args.after || !sameCursor(next, args.after)) {
      break;
    }

    results.push(latest);

    if (!AsyncResult.isSuccess(result)) {
      loading = true;
      break;
    }

    cursors.push(args.after);
    entries.push(...result.value.entries);
    next = result.value.next;
  }

  return { next, cursors, entries, results, loading };
}

function restoreGridPages<E extends { readonly _tag: string }>(
  wanted: number,
  first: typeof LibraryFolderPage.Type | null,
  pages: readonly GridPage<E>[],
) {
  const { next, loading, cursors, entries } = gridListing(first, pages);

  if (!wanted || loading) {
    return {};
  }

  return next && cursors.length < wanted
    ? { gridCursors: [...cursors, next] }
    : { laterEntries: entries };
}

const feedback = notice("library-folder");

const header =
  "flex min-h-9 items-center border-b border-line bg-surface-raised/50 px-3.5 text-[0.8125rem] font-semibold text-ink-muted";

const groupName = ({ entries }: LibraryRecent[number]) =>
  plural(entries.length, entries.every((e) => e.contents?.kind === "image") ? "image" : "file");

export const Collection = Html.component({
  name: "LibraryCollection",
  props: Props,
  model: Schema.Struct({
    menu: Schema.NullOr(OpenContextMenu),
    more: Schema.Boolean,
    gridCursors: Schema.Array(EntryCursor),
    gridPageCount: Schema.NullOr(Schema.Int),
    laterEntries: Schema.Array(Entry),
    opening: Schema.Array(Schema.String),
    previous: Schema.NullOr(LibraryFolderPage),
  }),
  message: Message,
  events: Events,
  reads: {
    list: { provider: OpenLibraryList, optional: true },
    toasts: { provider: ToastProvider, optional: true },
  },
  queries: {
    machineIcons: { query: MachineIcons, args: () => ({}) },
    projects: { query: LiveProjects, args: ({ props }) => ({ owner: props.owner }) },
    day: { query: Today, args: () => ({}) },
    recent: {
      query: Recent,
      onChange: (result) =>
        AsyncResult.isSuccess(result)
          ? Message.Ordered({
              ids: result.value.flatMap((row) =>
                row.entries.filter((entry) => !entry.folder).map((entry) => entry.id),
              ),
            })
          : undefined,
      args: ({ props: { owner, scope, base } }) =>
        (base ?? scope)._tag === "Recent" ? { owner } : undefined,
    },
    roots: {
      query: Folders,
      args: ({ props: { owner, scope, base, after } }) =>
        !after && (base ?? scope)._tag === "Root" ? { owner } : undefined,
    },
    folder: {
      query: FolderPage,
      dropPrevious: true,
      onChange: (result) =>
        AsyncResult.isSuccess(result) ? Message.Loaded({ page: result.value }) : undefined,
      args: ({ props: { owner, view, scope, base, after } }) => {
        const source = base ?? scope;

        return source._tag === "Folder" || (source._tag === "Root" && !source.projects)
          ? {
              owner,
              ...(source._tag === "Folder" && { in: source.place, archived: source.archived }),
              sort: folderSort(view),
              ...(view.layout === "grid" &&
                source._tag === "Folder" && { keptTogetherAsFiles: true as const }),
              ...(after && { after }),
            }
          : undefined;
      },
    },
    gridPages: {
      queryMany: FolderPage,
      onChange: () => Message.GridUpdated(),
      args: ({ props: { owner, scope, view }, model }) =>
        view.layout === "grid" && scope._tag === "Folder"
          ? model.gridCursors.map((after) => ({
              owner,
              in: scope.place,
              archived: scope.archived,
              sort: folderSort(view),
              keptTogetherAsFiles: true as const,
              after,
            }))
          : [],
    },
    archived: {
      query: Found,
      args: ({ props }) =>
        listsShelves(props)
          ? { owner: props.owner, text: noText, filter: { limit: 1 } }
          : undefined,
    },
    trash: {
      query: ReadTrash,
      args: ({ props }) => (listsShelves(props) ? { owner: props.owner } : undefined),
    },
    found: {
      query: Found,
      args: ({ props: { owner, scope, after } }) =>
        scope._tag === "Search" && !after
          ? { owner, text: scope.text, filter: scope.filter }
          : undefined,
    },
    foundLater: {
      query: Found,
      dropPrevious: true,
      args: ({ props: { owner, scope, after } }) =>
        scope._tag === "Search" && after
          ? { owner, text: scope.text, filter: { ...scope.filter, after } }
          : undefined,
    },
  },
}).make({
  init: () => ({
    menu: null,
    more: false,
    gridCursors: [],
    gridPageCount: null,
    laterEntries: [],
    opening: [],
    previous: null,
  }),
  onPropsChange: (props, previous) =>
    props.scope._tag !== previous.scope._tag ||
    props.view.layout !== previous.view.layout ||
    props.view.sort.by !== previous.view.sort.by ||
    props.view.sort.descending !== previous.view.sort.descending
      ? Message.MoreGrid({ cursors: [] })
      : undefined,
  update: {
    Prepare: ($, { id, place, preview }) => {
      if ($.model.opening.includes(id)) {
        return preview ? $ : $.evolve({ opening: (ids) => ids.filter((x) => x !== id) });
      }

      const { owner, view } = $.props;

      const load = PrepareFolder.make({
        owner,
        in: place,
        archived: false,
        sort: folderSort(view),
        ...(view.layout === "grid" && { keptTogetherAsFiles: true as const }),
        preview,
      });

      return (preview ? $ : $.evolve({ opening: (ids) => [...ids, id] })).run(
        Command.map(load, (problem) => (preview ? Component.noop : Message.Ready({ id, problem }))),
      );
    },
    Ordered: ($, { ids }) => $.send(OpenLibraryList, RecentOrder({ ids })),
    Loaded: ($, { page }) =>
      $.evolve({
        previous: page,
        ...restoreGridPages(
          $.model.gridPageCount ?? pagesBefore($.props, $.reads.list),
          page,
          $.queries.gridPages,
        ),
      }),
    GridUpdated: ($) =>
      $.evolve(
        restoreGridPages(
          $.model.gridPageCount ?? pagesBefore($.props, $.reads.list),
          loadedValue($.queries.folder),
          $.queries.gridPages,
        ),
      ),
    Ready: ($, { id, problem }) => {
      if (!$.model.opening.includes(id)) {
        return $;
      }

      const done = $.evolve({ opening: (ids) => ids.filter((x) => x !== id) });

      return problem
        ? done.send(ToastProvider, feedback.failed(problem))
        : done.send(ToastProvider, feedback.cleared).emit(Events.Toggled({ id }));
    },
    Sorted: ($, { sort }) => $.emit(Events.Sorted({ sort })),
    Requested: ($, { request }) => $.evolve({ menu: null }).emit(Events.Requested({ request })),
    Archived: ($) => $.emit(Events.Archived()),
    Cleared: ($) => $.emit(Events.Cleared()),
    Toggled: ($, { id }) => $.emit(Events.Toggled({ id })),
    Menu: ($, { change }) => $.evolve({ menu: changedMenu(change) }),
    More: ($) => {
      const pages = ($.props.page ?? 0) + 1;
      const shown = $.evolve({ more: true });

      return $.props.scope._tag === "Search" || pages <= pagesBefore($.props, $.reads.list)
        ? shown
        : shown.send(OpenLibraryList, LoadedLater({ list: listKey($.props), pages }));
    },
    MoreGrid: ($, { cursors }) => {
      const shown = $.evolve({ gridCursors: cursors, gridPageCount: cursors.length });

      return cursors.length
        ? shown.send(
            OpenLibraryList,
            LoadedLater({ list: listKey($.props), pages: cursors.length }),
          )
        : shown.evolve({ laterEntries: [] });
    },
    Retry: ($) => $.run(retryTree.make({})),
  },
  view: (h, { menu, more, opening, previous, laterEntries, gridPageCount }) => {
    const { expanded } = h.props;

    function nested(key: string, props: Props): Content {
      return Collection(h, { key, props, onEmit: (event) => event });
    }

    const {
      view: savedView,
      project,
      scope: requested,
      depth,
      after,
      dragging,
      base,
      shelf,
    } = h.props;

    const projectsOnly = requested._tag === "Root" && requested.projects;

    const view = projectsOnly
      ? {
          ...savedView,
          hiddenColumns: [...savedView.hiddenColumns, "size" as const],
          sort:
            savedView.sort.by === "size"
              ? { by: "title" as const, descending: false }
              : savedView.sort,
        }
      : savedView;

    const grid = view.layout === "grid";
    const frame = listFrame(view);

    const heading = "flex min-h-9 items-center text-sm font-semibold text-ink-muted";

    const hint = view.compact ? "library-tight min-h-9 text-sm" : "min-h-12 text-[0.9375rem]";
    const places = loadedPlaces(h.queries.projects) ?? noPlaces;
    const machines = loadedValue(h.queries.machineIcons) ?? [];
    const day = loadedValue(h.queries.day);
    const foundResult = after ? h.queries.foundLater : h.queries.found;
    const found = requested._tag === "Search" ? loadedValue(foundResult) : null;
    const scope = found ? requested : (base ?? requested);
    const recent = scope._tag === "Recent" ? loadedValue(h.queries.recent) : null;

    const currentPage = loadedValue(h.queries.folder);

    const folder =
      scope._tag === "Folder" || scope._tag === "Root" ? (currentPage ?? previous) : null;

    const roots = scope._tag === "Root" ? loadedValue(h.queries.roots) : null;
    const fullName = Boolean(h.props.fullName) || Boolean(folder?.folder?.folder?.keepTogether);

    const pages = gridListing(currentPage, h.queries.gridPages);

    const results = [
      h.queries.recent,
      h.queries.folder,
      foundResult,
      h.queries.roots,
      ...pages.results,
    ];

    const outdatedAbove = Boolean(h.props.outdatedAbove);

    const childProps = {
      owner: h.props.owner,
      view,
      project,
      depth,
      after,
      dragging,
      fullName,
      canDownload: h.props.canDownload,
      expanded,
      ...(shelf && { shelf }),
      outdatedAbove: outdatedAbove || isOutdated(results),
    };

    const error = failureOf(...results.map((result) => keepLoaded<unknown, ClientError>(result)));

    if (error?._tag === "LibraryItemMissing") {
      return h.p
        .key("missing")
        .attr("role", "alert")
        .class("p-5 text-center text-sm text-ink-muted")
        .children("This folder may have been deleted.");
    }

    if (error !== undefined) {
      return LoadFailed(h, {
        key: "failure",
        props: {
          message: describeFailure(error, "load these files"),
          waiting: results.some((result) => result.waiting),
        },
        onEmit: () => Message.Retry(),
      });
    }

    if (
      !day ||
      !(recent || folder || found || roots) ||
      (scope._tag === "Root" && !after && !roots)
    ) {
      return depth || after ? h.div : PanelLoading(h, "Loading the Library…");
    }

    const pagesShown = gridPageCount ?? pagesBefore(h.props, h.reads.list);
    const reloadingPages = pages.next !== null && pages.cursors.length < pagesShown;
    const reloaded = [...(folder?.entries ?? found?.entries ?? []), ...pages.entries];
    const reloadedIds = new Set(reloaded.map(({ id }) => id));

    const kept = reloadingPages ? laterEntries.filter(({ id }) => !reloadedIds.has(id)) : [];

    const entries: Entry[] = recent?.flatMap((row) => row.entries) ?? [...reloaded, ...kept];

    const projects: Entry[] = [];
    const empty: Entry[] = [];

    if (roots) {
      const known = new Set<string>();

      for (const f of roots) {
        if (f.parent || f.archived || !f.project) {
          continue;
        }

        const entry = {
          ...f,
          archived: undefined,
          path: [],
          opened: null,
          folder: { ...f, archived: 0 },
          contents: null,
        };

        const { archived: _, ...root } = entry;

        if (f.project) {
          known.add(f.project);
          (f.files || roots.some((child) => child.parent === f.id && !child.archived)
            ? projects
            : empty
          ).push(root);
        }
      }

      for (const [id, p] of places.projects) {
        if (!known.has(id)) {
          empty.push({
            id,
            name: p.name,
            description: null,
            parent: null,
            project: id,
            pinned: false,
            path: [],
            changedAt: "",
            opened: null,
            folder: { keepTogether: false, opensTo: null, files: 0, archived: 0 },
            contents: null,
          });
        }
      }

      entries.push(...projects, ...empty);
    }

    const pagedGrid = grid && scope._tag === "Folder" && requested._tag === "Folder";
    const listedPage = currentPage ?? (after ? previous : null);
    const nextListed = pagedGrid ? pages.next : listedPage?.next;
    const next = scope._tag === "Search" ? found?.next : nextListed;

    const projectsFolder = builtInEntry(
      "projects",
      projects.length,
      projects.reduce((latest, p) => (p.changedAt > latest ? p.changedAt : latest), ""),
    );

    const archivedCount = loadedValue(h.queries.archived)?.archived;
    const trashedCount = loadedValue(h.queries.trash)?.length;

    const showsArchive = Boolean(archivedCount) || failureOf(h.queries.archived) !== undefined;
    const showsTrash = Boolean(trashedCount) || failureOf(h.queries.trash) !== undefined;

    const shelves = [
      ...(showsArchive ? [builtInEntry("archive", archivedCount)] : []),
      ...(showsTrash ? [builtInEntry("trash", trashedCount)] : []),
    ];

    const current = [projectsFolder, ...shelves, ...entries].find((e) => e.id === menu?.target);

    const paths = Boolean(recent) || Boolean(found);
    const archivedKey = "archived-" + (folder?.folder?.id ?? project ?? "");
    const toggle = (id: string) => Message.Toggled({ id });

    const toggleRow = (
      id: string,
      label: string,
      icon: typeof Folder,
      level: number,
      open: boolean,
    ) =>
      h.button
        .attrs({ type: "button", "aria-expanded": open ? "true" : "false" })
        .on("click", toggle(id))
        .class(
          "group flex items-center text-start text-accent-text",
          grid ? "min-h-11 gap-2 text-sm" : treeRowSpacing,
          !grid && hint,
          !grid && "max-xs:min-h-11",
        )
        .style({ "--level": String(Math.min(level, 8)) })
        .children(
          Icon(h, icon, grid || view.compact ? "size-5" : "size-6 me-1.25"),
          h.span.class("group-hover:underline").children(label),
        );

    const layout = listLayout(view);

    const child = (id: string, level: number, body: Content) =>
      h.div
        .key("under-" + id)
        .class(
          grid ? "col-span-full" : "library-branch",
          !grid && paths && "library-session",
          view.compact && "library-tight",
        )
        .style({ "--level": String(Math.min(level, 7)) })
        .children(body);

    const render = (area: MenuArea<Message>) => {
      const row = (entry: Entry, activity?: LibraryRecent[number], virtual = false): Content => {
        const group = activity && activity.entries.length > 1;
        const id = group ? "session-" + entry.id : entry.id;
        const open = expanded.includes(id);

        const inline =
          group ||
          (!grid && entry.folder && !entry.folder.keepTogether && !paths && !entry.archived);

        const level =
          depth + (scope._tag === "Root" && !scope.projects && entry.project !== null ? 1 : 0);

        const place = virtual ? { project: entry.id } : { folder: entry.id };
        const prepare = (preview: boolean) => Message.Prepare({ id, place, preview });

        const title = entryRow(h, entry, {
          level,
          loading: opening.includes(id),
          warm:
            !group &&
            entry.folder &&
            !entry.folder.keepTogether &&
            !entry.archived &&
            (inline ? !open : !entry.folder.opensTo)
              ? prepare(true)
              : null,
          view,
          project,
          area,
          places,
          machines,
          paths,
          fullName,
          ...(shelf && { shelf }),
          open,
          toggle: inline ? (open || group ? toggle(id) : prepare(false)) : null,
          ...(activity && { recent: activity }),
          ...(group && { session: groupName(activity) }),
          ...(virtual && {
            virtual,
            href: AppRoute.Project.href({
              params: { projectId: entry.project ?? entry.id },
              search: { tab: "library" },
            }),
          }),
        });

        return h.li
          .key(id)
          .attr("data-row-key", id)
          .class("contents")
          .children(
            title,
            inline &&
              open &&
              child(
                id,
                level,
                group
                  ? h.ul.class(layout).children(activity.entries.map((e) => row(e)))
                  : nested(id, {
                      ...childProps,
                      depth: level + 1,
                      scope: Scope.Folder({
                        place,
                        archived: false,
                      }),
                      after: null,
                    }),
              ),
          );
      };

      const rows = (list: readonly Entry[]) =>
        h.ul.class(layout).children(list.map((entry) => row(entry)));

      const section = (title: string, body: Content, showColumns = true, sortable = false) =>
        h.section
          .key(title)
          .class(frame)
          .children(
            grid
              ? h.h2.class(heading).children(title)
              : entryListHeader(h, {
                  title,
                  view,
                  paths,
                  ...(shelf && { shelf }),
                  showColumns,
                  ...(sortable && { onSort: (sort) => Message.Sorted({ sort }) }),
                }),
            body,
          );

      const unfiltered = shelf !== undefined && Equal.equals(scope, base);

      const emptyText = h.div
        .class(
          depth
            ? "library-hint flex items-center text-ink-muted"
            : "p-5 text-center text-sm text-ink-muted",
          depth > 0 && hint,
        )
        .style({ "--level": String(Math.min(depth, 8)) })
        .children(
          scope._tag === "Search"
            ? [
                scope.filter.archived && (!shelf || unfiltered)
                  ? "Nothing archived."
                  : "No matches.",
                !unfiltered &&
                  Button(h, { tone: "quiet", onPress: Message.Cleared() }).children("Show all"),
              ]
            : scope._tag === "Recent"
              ? "No recent files."
              : "This folder is empty.",
        );

      const period = (at: string) => {
        const date = dayOf(at, day.zone) ?? day.today;

        if (date >= day.today) {
          return "Today";
        }

        if (date === addDays(day.today, -1)) {
          return "Yesterday";
        }

        if (date >= addDays(day.today, -7)) {
          return "Previous 7 days";
        }

        if (date >= addDays(day.today, -30)) {
          return "Previous 30 days";
        }

        return "Earlier";
      };

      if (recent) {
        return recent.length
          ? [...Map.groupBy(recent, (r) => period(r.at))].map(([date, items], index) =>
              section(
                date,
                h.ul.class(layout).children(items.map((item) => row(item.entries[0], item))),
                index === 0,
              ),
            )
          : emptyText;
      }

      const morePages =
        pagedGrid && next
          ? Message.MoreGrid({ cursors: [...pages.cursors, next] })
          : Message.More();

      const continuation =
        next &&
        kept.length === 0 &&
        (() => {
          if (pages.loading) {
            return PanelLoading(h, "Loading folders…");
          }

          const shownBefore =
            scope._tag !== "Search" && (h.props.page ?? 0) < pagesBefore(h.props, h.reads.list);

          if ((more || shownBefore) && !pagedGrid) {
            return nested(
              JSON.stringify(["next", view.sort, scope._tag === "Search" ? next : scope]),
              {
                ...childProps,
                scope: found ? Scope.Search(found.search) : scope,
                after: next,
                page: (h.props.page ?? 0) + 1,
              },
            );
          }

          return h.button
            .key(JSON.stringify(next))
            .attr("type", "button")
            .onMount(nearEnd({}).pipe(Mount.map(() => morePages)))
            .on("click", morePages)
            .class("min-h-11 w-full text-sm text-accent-text")
            .children("Show more");
        })();

      if (scope._tag === "Root") {
        const local = entries.filter((e) => !projectFolder(e));

        if (after) {
          return h.div.children(rows(local), continuation);
        }

        const all = expanded.includes("empty");
        const show = scope.projects || (!grid && !expanded.includes("projects"));

        const { by: orderBy, descending } = folderSort(view);

        const inOrder = (a: Entry, b: Entry) => {
          const name = a.name.localeCompare(b.name);

          const order =
            orderBy === "name"
              ? name
              : orderBy === "changed"
                ? a.changedAt.localeCompare(b.changedAt)
                : 0;

          return Number(b.pinned) - Number(a.pinned) || (descending ? -order : order) || name;
        };

        const projectRows = (list: readonly Entry[]) =>
          h.ul
            .class(layout)
            .children(list.toSorted(inOrder).map((e) => row(e, undefined, e.id === e.project)));

        const hidden = [...(show ? [] : projects), ...(show && all ? [] : empty)];

        const dropPlaces =
          dragging &&
          hidden.length > 0 &&
          h.div
            .key("drop-places")
            .children(
              h.h3.class(heading, !grid && "px-3.5").children("Other projects"),
              projectRows(hidden),
            );

        const listed = h.div.children(
          projectRows(all ? [...projects, ...empty] : projects),
          empty.length > 0 &&
            toggleRow(
              "empty",
              all ? "Hide empty projects" : "Show empty projects",
              all ? FolderOpen : Folder,
              scope.projects ? 0 : 1,
              all,
            ),
        );

        const listHeader = grid
          ? h.div.class(header, "justify-between max-xs:flex-wrap").children(
              "Folders",
              h.div.class("flex items-center gap-1 font-normal").children(
                h.select
                  .attr("aria-label", "Sort folders by")
                  .class("h-9 rounded bg-transparent px-1 hover:bg-fill-hover")
                  .value(view.sort.by === "files" ? "saved" : view.sort.by)
                  .on("change", ({ value }) => {
                    const by = sorts.find((x) => x.by === value)?.by ?? "title";

                    return Message.Sorted({ sort: { by, descending: by !== "title" } });
                  })
                  .children(
                    sorts.map(({ by, label }) =>
                      h.option.key(by).attr("value", by).children(label),
                    ),
                  ),
                h.button
                  .attrs({
                    type: "button",
                    "aria-label": view.sort.descending ? "Sort ascending" : "Sort descending",
                  })
                  .on(
                    "click",
                    Message.Sorted({
                      sort: { ...view.sort, descending: !view.sort.descending },
                    }),
                  )
                  .class("grid size-9 place-items-center rounded hover:bg-fill-hover")
                  .children(
                    Icon(h, view.sort.descending ? ArrowDownWideNarrow : ArrowUpNarrowWide),
                  ),
              ),
            )
          : entryListHeader(h, {
              title: "Folders",
              view,
              paths: false,
              onSort: (sort) => Message.Sorted({ sort }),
            });

        const builtInRow = (
          entry: Entry,
          { open, toggle: pressed }: { open: boolean; toggle: Message | null },
        ) =>
          entryRow(h, entry, {
            view,
            area,
            project,
            places,
            machines,
            paths: false,
            open,
            toggle: pressed,
            virtual: true,
          });

        const shelfRows =
          folder &&
          shelves.length > 0 &&
          h.ul.class("contents").children(
            shelves.map((entry) =>
              h.li
                .key(entry.id)
                .attr("data-row-key", entry.id)
                .class("contents")
                .children(builtInRow(entry, { open: false, toggle: null })),
            ),
          );

        return scope.projects
          ? section("Projects", h.div.children(listed, dropPlaces), true, true)
          : h.section
              .attr("aria-label", "Folders")
              .class(frame)
              .children(
                listHeader,
                h.div.class(layout).children(
                  builtInRow(projectsFolder, {
                    open: show,
                    toggle: grid ? null : toggle("projects"),
                  }),
                  show && child("projects", 0, listed),
                  h.ul.class("contents").children(local.map((e) => row(e))),
                  !next && shelfRows,
                ),
                !folder && PanelLoading(h, "Loading folders…"),
                continuation,
                next && h.div.class(layout, grid && "mt-3").children(shelfRows),
                dropPlaces,
              );
      }

      const pinned = scope._tag === "Search" && scope.filter.pinned;

      const byPin =
        pagedGrid && pagesShown
          ? entries.toSorted((a, b) => Number(b.pinned) - Number(a.pinned))
          : entries;

      const split =
        grid &&
        scope._tag === "Folder" &&
        entries.some((e) => e.folder && !e.folder.keepTogether) &&
        entries.some((e) => !e.folder || e.folder.keepTogether);

      const grouped = split
        ? h.div
            .class("space-y-3")
            .children(
              section("Folders", rows(byPin.filter((e) => e.folder && !e.folder.keepTogether))),
              section("Files", rows(byPin.filter((e) => !e.folder || e.folder.keepTogether))),
            )
        : null;

      const listing =
        grouped ??
        (entries.length === 0
          ? emptyText
          : pinned
            ? [...Map.groupBy(entries, (entry) => entry.path.join(" / ") || "Folders")].map(
                ([name, list]) => section(name, rows(list)),
              )
            : rows(byPin));

      const archive = folder?.archived ?? found?.archived ?? 0;

      const body = h.div.class(pinned ? "space-y-3" : "").children(
        listing,
        continuation,
        !after &&
          archive > 0 &&
          scope._tag === "Search" &&
          !scope.filter.archived &&
          Button(h, { tone: "quiet", onPress: Message.Archived() }).children(
            "Show " + plural(archive, "archived item"),
          ),
        !after &&
          archive > 0 &&
          scope._tag === "Folder" &&
          !scope.archived && [
            toggleRow(
              archivedKey,
              `${archive} archived`,
              Archive,
              depth,
              expanded.includes(archivedKey),
            ),
            expanded.includes(archivedKey) &&
              nested("archive", {
                ...childProps,
                depth: depth + 1,
                scope: { ...scope, archived: true },
              }),
          ],
      );

      if (after || depth || pinned) {
        return body;
      }

      if (shelf && scope._tag === "Search") {
        return section("Name", body, true, typedText(scope.text) === "");
      }

      return scope._tag === "Folder"
        ? h.section
            .attr("aria-label", folder?.folder?.name ?? "Files")
            .class(frame)
            .children(
              !grid &&
                entryListHeader(h, {
                  title: "Name",
                  view,
                  paths: false,
                  onSort: (sort) => Message.Sorted({ sort }),
                }),
              body,
            )
        : section(scope._tag === "Search" && scope.filter.archived ? "Archive" : "Results", body);
    };

    const menuSections = (): MenuSections<Message> => {
      if (!current) {
        return [];
      }

      const builtIn = builtInFolder(current);

      if (builtIn) {
        const { href } = builtIn;

        return [
          [
            { kind: "link", href, label: "Open folder", icon: Icon(h, FolderOpen) },
            openInNewTab(h, href),
          ],
        ];
      }

      if (current.id === current.project) {
        return [[openProject(h, current.project)]];
      }

      return entryMenu(h, current, project, (request) => Message.Requested({ request }), {
        canDownload: h.props.canDownload,
      });
    };

    return ContextMenu(h, {
      key: "entries",
      label: "Actions for " + (current?.name ?? "file"),
      open: menu,
      sections: menuSections(),
      onChange: (change) => Message.Menu({ change }),
      view: (area) =>
        h.div
          .attr("aria-busy", foundResult.waiting ? "true" : "false")
          .onMount(keepRowFocus())
          .children(
            h.div
              .attr("data-entry-list", "")
              .class(!depth && !after && "@container")
              .onMount(actionButtons({}))
              .children(
                h.div
                  .onMount(
                    dragSource({}).pipe(
                      Mount.map((id) => {
                        const entry = entries.find((e) => e.id === id);

                        return entry
                          ? Message.Requested({ request: { entry, action: "Lift" } })
                          : Component.noop;
                      }),
                    ),
                  )
                  .class("space-y-3")
                  .children(render(area)),
              ),
            !outdatedAbove &&
              isOutdated(results) &&
              RefreshNotice(h, {
                subject: "the file list",
                results,
                onRetry: Message.Retry(),
              }),
          ),
    });
  },
});
