import { Ellipsis, Folder, FolderOpen, Layers, Pin } from "lucide";

import { agentNames } from "#/ui/agentNames.ts";
import { formatBytes } from "#/ui/formatBytes.ts";
import { Icon } from "#/ui/Icon.ts";
import { PickedIcon } from "#/ui/PickedIcon.ts";
import { plural } from "#/ui/plural.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { reportedMachine } from "#/ui/reportedBy.ts";

import { shownColumns } from "../../overview/columnOrder.ts";
import { instant, projectOf } from "../../sessions/sessionsView.ts";
import { libraryPicture } from "../libraryPicture.ts";
import { kinds } from "../libraryTypes.ts";
import { pictureFrame } from "../pictureFit.ts";
import { addressOf, nameOf, projectFolder, type Entry } from "./entry.ts";

import type { Html } from "effect/ui/html";

import type { MenuArea } from "#/ui/ContextMenu.ts";
import type { LibraryView } from "@fleetfrog/protocol/domain/preferences";
import type { LibraryRecent } from "@fleetfrog/protocol/library/libraryEntries";

import type { SessionPlaces } from "../../sessions/sessionsView.ts";

export const columns = [
  { column: "project", label: "Location" },
  { column: "version", label: "Activity" },
  { column: "machine", label: "Machine" },
  { column: "files", label: "Files" },
  { column: "size", label: "Size" },
  { column: "saved", label: "Date" },
] as const;

export const sorts = [
  { by: "title", label: "Name" },
  { by: "saved", label: "Date" },
  { by: "size", label: "Size" },
] as const;
export type Activity = Pick<LibraryRecent[number], "at" | "why">;

const activity = (entry: Entry, recent?: Activity) => {
  if (recent?.why === "opened") {
    return "Opened";
  }

  if (recent?.why === "shown") {
    return "Shown in chat";
  }

  const data = entry.contents;

  if (!data) {
    return "";
  }

  if (!recent) {
    return kinds[data.kind].name;
  }

  const { client, clientLabel, source, reportedOrigin } = data.saved.by;

  const who = source
    ? agentNames[source.tool]
    : (reportedOrigin?.app ?? clientLabel ?? (client ? "an agent" : "you"));

  return data.version > 1 ? `Updated by ${who}` : `Saved by ${who}`;
};

export function entryRow<M>(
  h: Html.H<M>,
  entry: Entry,
  options: {
    view: LibraryView;
    places: SessionPlaces;
    project: string | null;
    area: MenuArea<M>;
    open: boolean;
    toggle: M | null;
    recent?: Activity;
    session?: string;
    paths: boolean;
    fullName?: boolean;
    virtual?: boolean;
    href?: string;
  },
) {
  const { view, places, project, area, open, toggle, recent, session, paths, virtual } = options;
  const { folder, contents, description, path, pinned, archived, match } = entry;
  const data = contents?.saved.by;
  const grid = view.layout === "grid";
  const compact = !grid && view.compact;
  const key = session ? "session-" + entry.id : entry.id;

  const label =
    session ??
    (paths && entry.opens ? entry.opens.name : options.fullName ? entry.name : nameOf(entry));

  const at = instant(recent?.at ?? archived?.at ?? entry.changedAt);
  const time = at && RelativeTime(h, { key: "time-" + key, props: { at } });
  const isProject = projectFolder(entry);
  const icon = projectOf(places, entry.project).icon;

  const location =
    path.slice(0, entry.opens && paths ? -1 : undefined).join(" / ") ||
    (isProject ? "Projects" : "");

  const detail = archived?.replacement
    ? `Replaced by ${archived.replacement.title}`
    : (archived?.reason ??
      (match
        ? [match.path, match.line?.replace(/^#{1,6}\s+/u, "")].filter(Boolean).join(" · ")
        : (description ?? contents?.saved.note)));

  const count = folder?.files;

  const cells = {
    project: location && [
      entry.project &&
        PickedIcon(h, {
          key: "project-" + key,
          icon,
          fallback: "project",
          className: "size-4 me-2 inline-block align-text-bottom",
        }),
      location,
    ],
    version: activity(entry, recent),
    machine: data?.source
      ? places.machines.get(data.source.machine)
      : data?.reportedOrigin
        ? reportedMachine(data.reportedOrigin, places.machines)
        : null,
    files:
      entry.id === "projects"
        ? plural(count ?? 0, "project")
        : count
          ? plural(count, "file")
          : null,
    size: contents && formatBytes(contents.size),
    saved: time,
  };

  const folderIcon =
    isProject && !open
      ? PickedIcon(h, {
          key: "icon-" + key,
          icon,
          fallback: "project",
          className: grid ? "size-9" : "size-5",
        })
      : Icon(h, open ? FolderOpen : Folder, grid ? "size-10" : "size-5");

  const picture =
    contents?.lead && (!folder || folder.keepTogether)
      ? libraryPicture(
          h,
          { ...contents, lead: contents.lead, filesMissing: contents.missing, item: entry.id },
          { available: true, iconClass: grid ? "size-9" : "size-5" },
        )
      : folderIcon;

  const narrow = "basis-24 shrink-0 @5xl:block";

  const widths = {
    project: paths ? "basis-1/5 @3xl:block" : "",
    version: "basis-44 shrink-0 @2xl:block",
    saved: "basis-28 shrink-0 @xl:block",
    size: narrow,
    files: narrow,
    machine: narrow,
  };

  const destination =
    !folder || entry.id === "projects" ? undefined : virtual ? "project/" + entry.id : entry.id;

  const title = h.span
    .class("flex min-w-0 items-center gap-1.5")
    .children(
      h.span
        .attrs({ dir: "auto", title: entry.name })
        .class("truncate font-semibold text-ink")
        .children(label),
      pinned && Icon(h, Pin, "size-3.5 shrink-0"),
      folder?.keepTogether && Icon(h, Layers, "size-3.5 shrink-0"),
      compact &&
        !paths &&
        detail &&
        h.span.class("hidden min-w-0 truncate text-[0.8125rem] @2xl:inline").children(detail),
    );

  const control =
    toggle === null
      ? h.a.attr("href", options.href ?? addressOf(entry, project))
      : h.button
          .attrs({ type: "button", "aria-expanded": open ? "true" : "false" })
          .on("click", toggle);

  const menu = !virtual && !session;

  const row = control
    .attrs({ draggable: "false", "aria-label": label, "aria-describedby": "about-" + key })
    .class(
      "flex min-w-0 flex-1 items-center text-start text-ink-muted focus-visible:-outline-offset-2",
      grid
        ? "flex-col gap-2 p-2"
        : compact
          ? "min-h-11 gap-2 px-2 text-sm sm:px-4"
          : "min-h-17 gap-3 px-3 sm:px-5",
    )
    .children(
      h.span
        .class(
          pictureFrame,
          "shrink-0 text-accent-text",
          grid
            ? "aspect-[5/3] w-full rounded-md bg-canvas"
            : compact
              ? "h-7 w-11 rounded"
              : "h-11.5 w-19 rounded-md max-sm:w-14",
          contents?.lead && "bg-canvas ring-1 ring-line ring-inset",
          session && "shadow-[2px_-2px_0_var(--color-line)]",
        )
        .children(picture),
      h.span
        .class("min-w-0", grid ? "w-full px-1 pb-1 pe-8" : "flex-1")
        .children(
          title,
          paths && (location || match?.path)
            ? h.span
                .class("block truncate text-xs leading-4", !grid && "@3xl:hidden")
                .children([location, match?.path].filter(Boolean).join(" / "))
            : !compact &&
                detail &&
                h.span.class("block truncate text-[0.8125rem]").children(detail),
          paths &&
            (location || match?.path) &&
            detail &&
            !grid &&
            h.span.class("hidden truncate text-xs leading-4 @3xl:block").children(detail),
        ),
      h.span
        .attr("id", "about-" + key)
        .class(grid ? "sr-only" : "contents")
        .children(
          pinned && h.span.class("sr-only").children("Pinned"),
          folder?.keepTogether && h.span.class("sr-only").children("Kept together"),
          shownColumns(columns, view).map(({ column }) =>
            h.span
              .key(column)
              .class("hidden min-w-0 truncate text-[0.8125rem]", widths[column])
              .children(cells[column]),
          ),
        ),
    );

  const wrapper = menu ? area(entry.id) : h.div;

  return wrapper
    .key(key)
    .attrs({
      "data-entry": entry.id,
      "data-folder": entry.id === "projects" ? "" : destination,
      draggable: menu && !isProject && !archived ? "true" : undefined,
    })
    .class(
      "relative flex min-w-0 items-center hover:bg-surface-raised data-drop:bg-accent-soft",
      grid ? "rounded-lg border border-line bg-surface" : !menu ? "pe-11" : "",
    )
    .children(
      row,
      menu &&
        h.button
          .attrs({
            type: "button",
            "aria-label": "Actions for " + label,
            "aria-haspopup": "menu",
            "data-entry-actions": "",
          })
          .class(
            "grid size-11 shrink-0 place-items-center rounded-md text-ink-muted hover:bg-fill-hover hover:text-ink",
            grid && "absolute end-0 bottom-0",
          )
          .children(Icon(h, Ellipsis)),
    );
}
