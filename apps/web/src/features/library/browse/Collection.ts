import { Schema } from "effect";
import { Component, Mount, UiSchema, type View } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { loadedValue } from "#/rpc/keepLoaded.ts";
import { Button } from "#/ui/Button.ts";
import {
  changedMenu,
  ContextMenu,
  ContextMenuChange,
  OpenContextMenu,
  type MenuArea,
} from "#/ui/ContextMenu.ts";
import { keepRowFocus } from "#/ui/keepRowFocus.ts";
import { PanelLoading } from "#/ui/Loading.ts";
import { plural } from "#/ui/plural.ts";
import { LibraryView } from "@fleetfrog/protocol/domain/preferences";
import {
  EntryCursor,
  LibraryPlace,
  LibraryTreeRead,
  type LibraryRecent,
} from "@fleetfrog/protocol/library/libraryEntries";

import { LiveProjects } from "../../projects/projectCommands.ts";
import { dayName } from "../../sessions/sessionDates.ts";
import { failureOf } from "../../sessions/sessionFailure.ts";
import { loadedPlaces, noPlaces } from "../../sessions/sessionList.ts";
import { SearchText, Today } from "../../sessions/sessionQueries.ts";
import { dayOf } from "../../sessions/sessionsView.ts";
import { describeFailure } from "../libraryFailure.ts";
import { dragSource } from "./drag.ts";
import { Request, projectFolder, type Entry } from "./entry.ts";
import { entryMenu } from "./entryMenu.ts";
import { entryRow } from "./entryRow.ts";
import { actionButtons, nearEnd } from "./mounts.ts";
import { FolderPage, Folders, Found, Recent, retryTree } from "./treeQueries.ts";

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
  fullName: Schema.optionalKey(Schema.Boolean),
  after: Schema.NullOr(EntryCursor),
  depth: Schema.Int,
  dragging: Schema.Boolean,
  expanded: Schema.Array(Schema.String),
});
type Props = typeof Props.Type;

const Events = UiSchema.TaggedEnum({
  Toggled: { id: Schema.String },
  Requested: { request: Request },
  Archived: {},
  Cleared: {},
});

const Message = UiSchema.TaggedEnum({
  Requested: { request: Request },
  Archived: {},
  Cleared: {},
  Toggled: { id: Schema.String },
  Menu: { change: ContextMenuChange },
  More: {},
  Retry: {},
});
type Message = typeof Message.Type;

const shell = "overflow-clip rounded-xl border border-line bg-surface";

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
  }),
  message: Message,
  events: Events,
  queries: {
    projects: { query: LiveProjects, args: ({ props }) => ({ owner: props.owner }) },
    day: { query: Today, args: () => ({}) },
    recent: {
      query: Recent,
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
      args: ({
        props: {
          owner,
          view: { sort },
          scope,
          base,
          after,
        },
      }) => {
        const source = base ?? scope;

        return source._tag === "Folder" || (source._tag === "Root" && !source.projects)
          ? {
              owner,
              ...(source._tag === "Folder" && { in: source.place, archived: source.archived }),
              sort: {
                by: ({ title: "name", size: "size", saved: "changed", files: "changed" } as const)[
                  sort.by
                ],
                descending: sort.descending,
              },
              ...(after && { after }),
            }
          : undefined;
      },
    },
    found: {
      query: Found,
      args: ({ props: { owner, scope, after } }) =>
        scope._tag === "Search"
          ? { owner, text: scope.text, filter: { ...scope.filter, ...(after && { after }) } }
          : undefined,
    },
  },
}).make({
  init: () => ({ menu: null, more: false }),
  update: {
    Requested: ($, { request }) => $.evolve({ menu: null }).emit(Events.Requested({ request })),
    Archived: ($) => $.emit(Events.Archived()),
    Cleared: ($) => $.emit(Events.Cleared()),
    Toggled: ($, { id }) => $.emit(Events.Toggled({ id })),
    Menu: ($, { change }) => $.evolve({ menu: changedMenu(change) }),
    More: ($) => $.evolve({ more: true }),
    Retry: ($) => $.run(retryTree.make({})),
  },
  view: (h, { menu, more }) => {
    const { expanded } = h.props;

    function nested(
      key: string,
      props: Props,
    ): View.Content<Message, FolderPage | Folders | Found | LiveProjects | Recent | Today> {
      return Collection(h, { key, props, onEmit: (event) => event });
    }

    const { view, project, scope: requested, depth, after, dragging, base } = h.props;
    const grid = view.layout === "grid";
    const places = loadedPlaces(h.queries.projects) ?? noPlaces;
    const day = loadedValue(h.queries.day);
    const found = requested._tag === "Search" ? loadedValue(h.queries.found) : null;
    const scope = found ? requested : (base ?? requested);
    const recent = scope._tag === "Recent" ? loadedValue(h.queries.recent) : null;

    const folder =
      scope._tag === "Folder" || scope._tag === "Root" ? loadedValue(h.queries.folder) : null;

    const roots = scope._tag === "Root" ? loadedValue(h.queries.roots) : null;
    const fullName = Boolean(h.props.fullName) || Boolean(folder?.folder?.folder?.keepTogether);

    const childProps = {
      owner: h.props.owner,
      view,
      project,
      depth,
      after,
      dragging,
      fullName,
      expanded,
    };

    const error = failureOf(h.queries.recent, h.queries.folder, h.queries.found, h.queries.roots);

    if (error !== undefined) {
      return h.div
        .class("p-4 text-sm")
        .children(
          h.p.attr("role", "alert").children(describeFailure(error, "load these files")),
          Button(h, { onPress: Message.Retry() }).children("Try again"),
        );
    }

    if (
      !day ||
      !(recent || folder || found || roots) ||
      (scope._tag === "Root" && !after && !roots)
    ) {
      return PanelLoading(h, "Loading the Library…");
    }

    const entries: Entry[] = recent?.flatMap((row) => row.entries) ?? [
      ...(folder?.entries ?? found?.entries ?? []),
    ];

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
          changedAt: "",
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

    const next = folder?.next ?? found?.next;
    const current = entries.find((e) => e.id === menu?.target);
    const paths = Boolean(recent) || Boolean(found);
    const archivedKey = "archived-" + (folder?.folder?.id ?? project ?? "");
    const toggle = (id: string) => Message.Toggled({ id });

    const layout = grid
      ? view.smallTiles
        ? "grid grid-cols-[repeat(auto-fill,minmax(min(9rem,100%),1fr))] gap-2 p-2"
        : "grid grid-cols-[repeat(auto-fill,minmax(min(15rem,100%),1fr))] gap-3 p-3"
      : "";

    const child = (
      id: string,
      body: View.Content<Message, FolderPage | Folders | Found | LiveProjects | Recent | Today>,
    ) =>
      h.div
        .key("under-" + id)
        .class(
          grid
            ? "col-span-full"
            : depth < 4
              ? "ms-4 border-s border-line sm:ms-8"
              : "border-s border-line ps-1",
        )
        .children(body);

    const render = (area: MenuArea<Message>) => {
      const row = (
        entry: Entry,
        activity?: LibraryRecent[number],
        virtual = false,
      ): View.Content<Message, FolderPage | Folders | Found | LiveProjects | Recent | Today> => {
        const group = activity && activity.entries.length > 1;
        const id = group ? "session-" + entry.id : entry.id;
        const open = expanded.includes(id);

        const inline =
          group ||
          (!grid && entry.folder && !entry.folder.keepTogether && !paths && !entry.archived);

        const title = entryRow(h, entry, {
          view,
          project,
          area,
          places,
          paths,
          fullName,
          open,
          toggle: inline ? toggle(id) : null,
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
                group
                  ? h.ul.class(layout).children(activity.entries.map((e) => row(e)))
                  : nested(id, {
                      ...childProps,
                      depth: depth + 1,
                      scope: Scope.Folder({
                        place: virtual ? { project: entry.id } : { folder: entry.id },
                        archived: false,
                      }),
                      after: null,
                    }),
              ),
          );
      };

      const rows = (list: readonly Entry[]) =>
        h.ul.class(layout).children(list.map((entry) => row(entry)));

      const section = (
        title: string,
        body: View.Content<Message, FolderPage | Folders | Found | LiveProjects | Recent | Today>,
      ) => h.section.key(title).class(shell).children(h.h2.class(header).children(title), body);

      const emptyText = h.div
        .class("p-5 text-center text-sm text-ink-muted")
        .children(
          scope._tag === "Search"
            ? [
                scope.filter.archived ? "Nothing archived." : "No matches.",
                Button(h, { tone: "quiet", onPress: Message.Cleared() }).children("Show all"),
              ]
            : scope._tag === "Recent"
              ? "No recent files."
              : "This folder is empty.",
        );

      if (recent) {
        return recent.length
          ? [...Map.groupBy(recent, (r) => dayOf(r.at, day.zone) ?? day.today)].map(
              ([date, items]) =>
                section(
                  dayName(date, day.today),
                  h.ul.class(layout).children(items.map((item) => row(item.entries[0], item))),
                ),
            )
          : emptyText;
      }

      const continuation =
        next &&
        (more
          ? nested("next", { ...childProps, scope, after: next })
          : h.button
              .attr("type", "button")
              .onMount(nearEnd({}).pipe(Mount.map(() => Message.More())))
              .on("click", Message.More())
              .class("min-h-11 w-full text-sm text-accent-text")
              .children("Show more"));

      if (scope._tag === "Root") {
        const local = entries.filter((e) => !projectFolder(e));

        if (after) {
          return h.div.children(rows(local), continuation);
        }

        const all = dragging || expanded.includes("empty");
        const show = scope.projects || dragging || (!grid && !expanded.includes("projects"));

        const visible = [...projects, ...(all ? empty : [])].toSorted(
          (a, b) => Number(b.pinned) - Number(a.pinned) || a.name.localeCompare(b.name),
        );

        const virtual = {
          id: "projects",
          name: "Projects",
          path: [],
          description: null,
          pinned: false,
          opened: null,
          changedAt: "",
          contents: null,
          folder: { files: projects.length, archived: 0, opensTo: null, keepTogether: false },
          project: null,
          parent: null,
        };

        const listed = h.div.children(
          h.ul.class(layout).children(visible.map((e) => row(e, undefined, e.id === e.project))),
          empty.length > 0 &&
            !dragging &&
            h.button
              .attrs({ type: "button", "aria-expanded": all ? "true" : "false" })
              .class("min-h-11 px-4 text-sm text-accent-text hover:underline")
              .on("click", toggle("empty"))
              .children(all ? "Hide empty projects" : "Show empty projects"),
        );

        return scope.projects
          ? section("Projects", listed)
          : h.section
              .attr("aria-label", "Folders")
              .class(shell)
              .children(
                h.div.class(layout).children(
                  entryRow(h, virtual, {
                    view,
                    area,
                    project,
                    places,
                    paths: false,
                    open: show,
                    toggle: grid ? null : toggle("projects"),
                    virtual: true,
                    href: AppRoute.Library.href({ search: { browse: "projects" } }),
                  }),
                  show && child("projects", listed),
                  h.ul.class("contents").children(local.map((e) => row(e))),
                ),
                !folder && PanelLoading(h, "Loading folders…"),
                continuation,
              );
      }

      const pinned = scope._tag === "Search" && scope.filter.pinned;

      const listing =
        entries.length === 0
          ? emptyText
          : pinned
            ? [...Map.groupBy(entries, (entry) => entry.path.join(" / ") || "Folders")].map(
                ([name, list]) => section(name, rows(list)),
              )
            : rows(entries);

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
            h.button
              .attrs({
                type: "button",
                "aria-expanded": expanded.includes(archivedKey) ? "true" : "false",
              })
              .on("click", toggle(archivedKey))
              .class("min-h-11 px-4 text-sm text-accent-text")
              .children(`${archive} archived`),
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

      return scope._tag === "Folder"
        ? h.section
            .attr("aria-label", folder?.folder?.name ?? "Files")
            .class(shell)
            .children(body)
        : section(scope._tag === "Search" && scope.filter.archived ? "Archive" : "Results", body);
    };

    return ContextMenu(h, {
      key: "entries",
      label: "Actions for " + (current?.name ?? "file"),
      open: menu,
      sections: current
        ? entryMenu(h, current, project, (request) => Message.Requested({ request }))
        : [],
      onChange: (change) => Message.Menu({ change }),
      view: (area) =>
        h.div
          .attr("aria-busy", h.queries.found.waiting ? "true" : "false")
          .onMount(keepRowFocus())
          .children(
            h.div
              .attr("data-entry-list", "")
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
          ),
    });
  },
});
