import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { ArchiveRestore, FolderOpen, Trash2 } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { keepLoaded } from "#/rpc/keepLoaded.ts";
import { Button } from "#/ui/Button.ts";
import {
  changedMenu,
  ContextMenu,
  ContextMenuChange,
  OpenContextMenu,
  openInNewTab,
  type MenuSections,
} from "#/ui/ContextMenu.ts";
import { dateOnly } from "#/ui/dateFormats.ts";
import { Icon } from "#/ui/Icon.ts";
import { keepRowFocus } from "#/ui/keepRowFocus.ts";
import { PanelLoading } from "#/ui/Loading.ts";
import { plural } from "#/ui/plural.ts";
import { RefreshNotice } from "#/ui/RefreshNotice.ts";
import { LibraryView } from "@fleetfrog/protocol/domain/preferences";
import { LibrarySort } from "@fleetfrog/protocol/library/libraryItem";
import { searchWords } from "@fleetfrog/protocol/library/searchWords";

import { LoadFailed } from "../../overview/LoadFailed.ts";
import { LiveProjects } from "../../projects/projectCommands.ts";
import { failureOf } from "../../sessions/sessionFailure.ts";
import { loadedPlaces, noPlaces } from "../../sessions/sessionList.ts";
import { SearchText } from "../../sessions/sessionQueries.ts";
import { nameOf, type RowEntry } from "../browse/entry.ts";
import { entryListHeader } from "../browse/entryListHeader.ts";
import { entryRow } from "../browse/entryRow.ts";
import { listFrame, listLayout } from "../browse/listLayout.ts";
import { actionButtons } from "../browse/mounts.ts";
import { describeFailure } from "../libraryFailure.ts";
import { ReadTrash, refreshTrash, typedText } from "../libraryQueries.ts";
import { kinds, LibraryType } from "../libraryTypes.ts";
import { TrashAction } from "./TrashAction.ts";
import { findUnchanged, targetKey, targetName, TrashedEntry } from "./trashedEntry.ts";

const Chosen = Schema.Struct({
  action: Schema.Literals(["Restore", "Erase"]),
  entry: TrashedEntry,
});

const Message = UiSchema.TaggedEnum({
  Menu: { change: ContextMenuChange },
  Chose: Chosen.fields,
  Cancelled: {},
  Removed: {},
  Sorted: { sort: LibrarySort },
  Cleared: {},
  Retried: {},
});

const Events = UiSchema.TaggedEnum({ Sorted: { sort: LibrarySort }, Cleared: {} });

const list = Html.ref("Library trash list", "section");

const addressOf = ({ item, version }: TrashedEntry) =>
  version === null
    ? AppRoute.LibraryItem.href({ params: { item } })
    : AppRoute.LibraryVersion.href({ params: { item, version } });

const isPlainFolder = ({ folder }: TrashedEntry) => folder !== null && !folder.keepTogether;

function rowOf(entry: TrashedEntry): RowEntry {
  const { title, icon, version, versions, folder, kind, size, path, project, trashedAt } = entry;
  const name = nameOf({ name: title, folder: folder && { ...folder, opensTo: null, archived: 0 } });

  return {
    id: targetKey(entry),
    name: version === null ? title : `${name} · Version ${version}`,
    description: [
      version === null && versions > 1 && plural(versions, "version"),
      `Kept until ${dateOnly.format(new Date(entry.erasedAfter))}`,
    ]
      .filter(Boolean)
      .join(" · "),
    ...(icon && { icon }),
    parent: null,
    project,
    path,
    pinned: false,
    changedAt: trashedAt,
    opened: null,
    folder: version === null && folder ? { ...folder, opensTo: null, archived: 0 } : null,
    contents: isPlainFolder(entry) ? null : { kind, size },
    size,
  };
}

const compare = {
  title: (a: TrashedEntry, b: TrashedEntry) => a.title.localeCompare(b.title),
  saved: (a: TrashedEntry, b: TrashedEntry) => a.trashedAt.localeCompare(b.trashedAt),
  size: (a: TrashedEntry, b: TrashedEntry) => a.size - b.size,
};

const sortTrash = (entries: readonly TrashedEntry[], { by, descending }: LibrarySort) => {
  const order = compare[by === "files" ? "saved" : by];

  return entries.toSorted((a, b) => (descending ? -1 : 1) * order(a, b));
};

const Filter = Schema.Struct({
  text: SearchText,
  type: Schema.optionalKey(LibraryType),
  projects: Schema.optionalKey(Schema.Array(Schema.NullOr(Schema.String))),
});

const matches = ({ text, type, projects }: typeof Filter.Type) => {
  const typed = typedText(text).toLowerCase();
  const words = typed ? searchWords(typed) : [];

  return (entry: TrashedEntry) => {
    const named = [targetName(entry), ...entry.path].join(" ").toLowerCase();

    return (
      words.every((word) => named.includes(word)) &&
      (!type || (!isPlainFolder(entry) && kinds[entry.kind].type === type)) &&
      (!projects?.length || projects.includes(entry.project))
    );
  };
};

export const TrashList = Html.component({
  name: "LibraryTrashList",
  props: Schema.Struct({ owner: Schema.String, view: LibraryView, filter: Filter }),
  model: Schema.Struct({
    menu: Schema.NullOr(OpenContextMenu),
    chosen: Schema.NullOr(Chosen),
  }),
  message: Message,
  events: Events,
  queries: {
    trash: { query: ReadTrash, args: ({ props }) => ({ owner: props.owner }) },
    projects: { query: LiveProjects, args: ({ props }) => ({ owner: props.owner }) },
  },
})
  .make({
    init: () => ({ menu: null, chosen: null }),
    update: {
      Menu: ($, { change }) => $.evolve({ menu: changedMenu(change) }),
      Chose: ($, chosen) => $.evolve({ menu: null, chosen }),
      Cancelled: ($) => $.evolve({ chosen: null }),
      Removed: ($) => {
        const erased = $.model.chosen?.action === "Erase";
        const closed = $.evolve({ chosen: null });

        return erased ? closed.run(HtmlCommand.focus(list, () => Component.noop)) : closed;
      },
      Sorted: ($, { sort }) => $.emit(Events.Sorted({ sort })),
      Cleared: ($) => $.emit(Events.Cleared()),
      Retried: ($) => $.run(refreshTrash.make({})),
    },
    view: (h, { menu, chosen }) => {
      const { owner, view: savedView, filter } = h.props;
      const trash = keepLoaded(h.queries.trash);
      const failure = failureOf(trash);

      if (failure !== undefined) {
        return LoadFailed(h, {
          key: "failure",
          props: {
            message: describeFailure(failure, "load the trash"),
            waiting: h.queries.trash.waiting,
          },
          onEmit: () => Message.Retried(),
        });
      }

      if (!AsyncResult.isSuccess(trash)) {
        return PanelLoading(h, "Loading the trash…");
      }

      const all = trash.value;
      const shown = sortTrash(all.filter(matches(filter)), savedView.sort);
      const places = loadedPlaces(h.queries.projects) ?? noPlaces;
      const grid = savedView.layout === "grid";
      const busy = chosen !== null;
      const live = chosen && findUnchanged(all, chosen.entry);
      const current = shown.find((entry) => targetKey(entry) === menu?.target);

      const view = {
        ...savedView,
        hiddenColumns: [...savedView.hiddenColumns, "machine" as const, "created" as const],
      };

      const sections = (entry: TrashedEntry): MenuSections<typeof Message.Type> => {
        const href = addressOf(entry);

        return [
          [
            ...(entry.folder && entry.version === null
              ? [
                  {
                    kind: "link" as const,
                    href,
                    label: "Open folder",
                    icon: Icon(h, FolderOpen),
                  },
                ]
              : []),
            openInNewTab(h, href),
          ],
          [
            {
              kind: "action",
              label: "Restore",
              disabled: busy,
              icon: Icon(h, ArchiveRestore),
              onPick: Message.Chose({ action: "Restore", entry }),
            },
          ],
          [
            {
              kind: "action",
              label: "Delete permanently",
              disabled: busy,
              icon: Icon(h, Trash2),
              onPick: Message.Chose({ action: "Erase", entry }),
              opensDialog: true,
              destructive: true,
            },
          ],
        ];
      };

      return h.div.children(
        RefreshNotice(h, {
          subject: "the trash",
          results: [h.queries.trash],
          onRetry: Message.Retried(),
        }),
        ContextMenu(h, {
          key: "entries",
          label: "Actions for " + (current ? targetName(current) : "item"),
          open: menu,
          sections: current ? sections(current) : [],
          onChange: (change) => Message.Menu({ change }),
          view: (area) =>
            h.div.onMount(keepRowFocus()).children(
              h.section
                .ref(list)
                .attrs({ "aria-label": "Trash", tabindex: "-1", "data-entry-list": "" })
                .class("@container", listFrame(view))
                .onMount(actionButtons({}))
                .children(
                  !grid &&
                    entryListHeader(h, {
                      title: "Name",
                      view,
                      paths: true,
                      shelf: "trash",
                      onSort: (sort) => Message.Sorted({ sort }),
                    }),
                  shown.length > 0
                    ? h.ul.class(listLayout(view)).children(
                        shown.map((entry) =>
                          h.li
                            .key(targetKey(entry))
                            .attr("data-row-key", targetKey(entry))
                            .class("contents")
                            .children(
                              entryRow(h, rowOf(entry), {
                                view,
                                area,
                                places,
                                machines: [],
                                project: null,
                                paths: true,
                                shelf: "trash",
                                href: addressOf(entry),
                                open: false,
                                toggle: null,
                              }),
                            ),
                        ),
                      )
                    : h.div
                        .class("p-5 text-center text-sm text-ink-muted")
                        .children(
                          all.length === 0
                            ? "No deleted items or versions."
                            : [
                                "No matches.",
                                Button(h, { tone: "quiet", onPress: Message.Cleared() }).children(
                                  "Show all",
                                ),
                              ],
                        ),
                ),
            ),
        }),
        chosen &&
          TrashAction(h, {
            key: "action",
            props: {
              owner,
              action: chosen.action,
              entry: live ?? chosen.entry,
              gone: !live,
            },
            onEmit: (event) => event,
          }),
      );
    },
  })
  .pipe(Component.provide([ReadTrash.layer, LiveProjects.layer]));
