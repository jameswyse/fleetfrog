import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ArrowLeft, Download, Ellipsis, List, ScanEye } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { changedMenu, ContextMenu, ContextMenuChange, OpenContextMenu } from "#/ui/ContextMenu.ts";
import { Icon } from "#/ui/Icon.ts";

import { CopyLink } from "../CopyLink.ts";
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
const projects = AppRoute.Library.href({ search: { browse: "projects" } });
const link = "inline-flex min-h-11 items-center text-ink-muted hover:text-ink hover:underline";

const Crumb = Schema.Struct({ name: Schema.String, href: Schema.String });
type Crumb = typeof Crumb.Type;

const root = { name: "Folders", href: folders };
const projectRoot = { name: "Projects", href: projects };

export function folderAncestors(entry: Entry, known: LibraryFolders | null): readonly Crumb[] {
  const byId = new Map(known?.map((folder) => [folder.id, folder]));
  const ancestors: Crumb[] = [];
  let id = entry.parent;
  let index = entry.path.length - 1;

  while (id && index >= 0) {
    const folder = byId.get(id);
    ancestors.push({ name: folder?.name ?? entry.path[index] ?? "", href: filesOf(id) });
    id = folder?.parent ?? null;
    index--;
  }

  return [root, ...(entry.project ? [projectRoot] : []), ...ancestors.toReversed()];
}

function folderPath<M>(h: Html.H<M>, name: string, ancestors: readonly Crumb[], preview = false) {
  const separator = h.span.attr("aria-hidden", "true").class("text-ink-muted").children("/");
  const last = ancestors.at(-1);

  return [
    h.a
      .attrs({ href: last?.href ?? folders, "aria-label": "Back to folders" })
      .class(
        link,
        "-ms-[14px] w-[44px] shrink-0 justify-center rounded-md hover:bg-fill-hover max-xs:ms-0 max-xs:justify-start",
      )
      .children(Icon(h, ArrowLeft)),
    h.nav
      .attr("aria-label", "Folder path")
      .class("@container min-w-0 flex-1")
      .children(
        h.div.class("flex min-w-0 items-center gap-2").children(
          ancestors.map(({ name: label, href }, index) =>
            h.span
              .key(href)
              .class(
                "flex min-w-0 max-w-[35%] items-center gap-2",
                index > 0 && index < ancestors.length - 1 && "@max-xl:hidden",
                index < ancestors.length - 1 && "@max-xs:hidden",
                preview && "@max-xs:hidden",
              )
              .children(
                h.a
                  .attr("href", href)
                  .class(link, "min-w-0")
                  .children(h.span.class("truncate").children(label)),
                separator,
              ),
          ),
          h.h1
            .attrs({ title: name, "aria-current": "page" })
            .class("min-w-0 truncate font-semibold")
            .children(name),
        ),
      ),
  ];
}

export function projectsHeader<M>(h: Html.H<M>) {
  return h.header
    .class("flex min-w-0 items-center gap-2 text-sm")
    .children(folderPath(h, "Projects", [root]));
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
      h.div.class("flex min-w-0 items-center gap-2").children(
        folderPath(h, name, h.props.ancestors, preview),
        preview &&
          CopyLink(h, {
            key: id,
            props: { item: id, version: entry.contents?.version ?? null, file: h.props.file },
          }),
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
      ),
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
