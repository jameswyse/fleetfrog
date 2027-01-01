import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Download, Ellipsis, List, ScanEye } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { changedMenu, ContextMenu, ContextMenuChange, OpenContextMenu } from "#/ui/ContextMenu.ts";
import { Icon } from "#/ui/Icon.ts";
import { PathBar } from "#/ui/PathBar.ts";
import { PickedIcon } from "#/ui/PickedIcon.ts";

import { CopyLink } from "../CopyLink.ts";
import { OpenItemTab, standaloneAddress } from "../OpenItemTab.ts";
import { builtInFolders } from "./builtInFolders.ts";
import { Entry, Request, addressOf, filesOf, downloadOf } from "./entry.ts";
import { entryMenu } from "./entryMenu.ts";
import { actionButtons } from "./mounts.ts";

import type { LibraryFolders } from "@fleetfrog/protocol/library/libraryEntries";

const Events = UiSchema.TaggedEnum({ Requested: { request: Request } });

const Message = UiSchema.TaggedEnum({
  Requested: { request: Request },
  Menu: { change: ContextMenuChange },
});

const folders = AppRoute.Library.href({ search: { browse: "folders" } });
const link = "inline-flex min-h-11 items-center text-ink-muted hover:text-ink hover:underline";

const Crumb = Schema.Struct({ name: Schema.String, href: Schema.String });
type Crumb = typeof Crumb.Type;

const root = { name: "Folders", href: folders };

const crumb = (id: keyof typeof builtInFolders): Crumb => {
  const { name, href } = builtInFolders[id];

  return { name, href };
};

export function folderAncestors(
  entry: Entry,
  known: LibraryFolders | null,
  { trashed = false }: { readonly trashed?: boolean } = {},
): readonly Crumb[] {
  const shelf = trashed ? "trash" : entry.archived ? "archive" : null;
  const byId = new Map(known?.map((folder) => [folder.id, folder]));
  const ancestors: Crumb[] = [];
  let id = entry.parent;
  let index = entry.path.length - 1;

  while (id && index >= 0) {
    const folder = byId.get(id);

    if (shelf && (shelf === "trash" ? !known || folder : !folder?.archived)) {
      break;
    }

    ancestors.push({ name: folder?.name ?? entry.path[index] ?? "", href: filesOf(id) });
    id = folder?.parent ?? null;
    index--;
  }

  return [
    root,
    ...(shelf ? [crumb(shelf)] : entry.project ? [crumb("projects")] : []),
    ...ancestors.toReversed(),
  ];
}

export function builtInHeader<M>(h: Html.H<M>, id: keyof typeof builtInFolders) {
  return PathBar(h, {
    name: builtInFolders[id].name,
    levels: [root],
    label: "Folder path",
    backLabel: "Back to folders",
  });
}

export const FolderHeader = Html.component({
  name: "LibraryFolderHeader",
  props: Schema.Struct({
    entry: Entry,
    ancestors: Schema.Array(Crumb),
    preview: Schema.Boolean,
    trashed: Schema.Boolean,
    canDownload: Schema.Boolean,
    file: Schema.NullOr(Schema.String),
    draft: Schema.NullOr(Schema.String),
    download: Schema.NullOr(Schema.String),
  }),
  message: Message,
  model: Schema.NullOr(OpenContextMenu),
  events: Events,
}).make({
  init: () => null,
  update: {
    Menu: ($, { change }) => $.set(changedMenu(change)($.model)),
    Requested: ($, { request }) => $.set(null).emit(Events.Requested({ request })),
  },
  view: (h, menu) => {
    const { entry, preview } = h.props;
    const { id, name, folder } = entry;

    const download = downloadOf(entry, {
      canDownload: h.props.canDownload,
      fileDownload: h.props.download,
    });

    const label = "Actions for " + name;

    return h.header.class("min-w-0 text-sm").children(
      PathBar(h, {
        name,
        ...(entry.icon && {
          icon: PickedIcon(h, {
            key: "icon",
            icon: entry.icon,
            fallback: "group",
            className: "size-4.5 text-accent-text",
          }),
        }),
        levels: h.props.ancestors,
        label: "Folder path",
        backLabel: "Back to folders",
        actions: [
          preview &&
            CopyLink(h, {
              key: id,
              props: { item: id, version: entry.contents?.version ?? null, file: h.props.file },
            }),
          preview &&
            folder?.keepTogether &&
            OpenItemTab(h, standaloneAddress(id, h.props.file ? { file: h.props.file } : {})),
          preview &&
            download &&
            h.a
              .attrs({
                href: download,
                download: download === h.props.download ? "" : undefined,
                rel: "external",
                "aria-label": "Download",
                title: "Download",
              })
              .class(
                "inline-flex size-11 shrink-0 items-center justify-center rounded-md text-ink-muted hover:bg-fill-hover",
              )
              .children(Icon(h, Download)),
          !h.props.trashed &&
            ContextMenu(h, {
              key: "folder",
              label,
              open: menu,
              sections: entryMenu(h, entry, null, (request) => Message.Requested({ request }), {
                canDownload: h.props.canDownload,
              }),
              onChange: (change) => Message.Menu({ change }),
              view: (area) =>
                h.div
                  .attr("data-entry-list", "")
                  .onMount(actionButtons({}))
                  .children(
                    area(id).children(
                      h.button
                        .attrs({
                          type: "button",
                          "data-entry-actions": "",
                          "aria-label": label,
                          "aria-haspopup": "menu",
                        })
                        .class(
                          "grid size-11 place-items-center rounded-md text-ink-muted hover:bg-fill-hover",
                        )
                        .children(Icon(h, Ellipsis)),
                    ),
                  ),
            }),
        ],
      }),
      !preview &&
        h.props.draft &&
        h.a
          .attr(
            "href",
            AppRoute.LibraryItem.href({ params: { item: id }, search: { file: h.props.draft } }),
          )
          .class(link, "text-accent-text")
          .children("Continue editing " + h.props.draft),
      preview &&
        !folder?.opensTo &&
        h.a.attr("href", filesOf(id)).class(link).children(Icon(h, List), "Files"),
      folder?.opensTo &&
        h.nav
          .attr("aria-label", "Folder view")
          .class("flex rounded-md bg-fill-hover p-0.5 text-[0.8125rem] sm:w-fit")
          .children(
            ["Preview", "Files"].map((tab, index) =>
              h.a
                .key(tab)
                .attrs({
                  href: index ? filesOf(id) : addressOf(entry, null),
                  "aria-current": preview === (index === 0) ? "page" : undefined,
                })
                .class(
                  "flex min-h-9 flex-1 items-center justify-center gap-2 rounded px-4 text-ink-muted aria-[current]:bg-surface aria-[current]:text-ink aria-[current]:shadow-xs pointer-coarse:min-h-11",
                )
                .children(Icon(h, index ? List : ScanEye), tab),
            ),
          ),
    );
  },
});
