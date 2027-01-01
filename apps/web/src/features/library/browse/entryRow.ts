import {
  Ellipsis,
  Eye,
  FilePenLine,
  FilePlus2,
  Folder,
  FolderKanban,
  FolderOpen,
  FolderSymlink,
  Layers,
  LoaderCircle,
  MessageSquare,
  Pin,
} from "lucide";

import { agentNames } from "#/ui/agentNames.ts";
import { formatBytes } from "#/ui/formatBytes.ts";
import { Icon } from "#/ui/Icon.ts";
import { MachineLabel, type PicturedMachine } from "#/ui/machineIcons/MachineLabel.ts";
import { PickedIcon } from "#/ui/PickedIcon.ts";
import { plural } from "#/ui/plural.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { reportedMachine } from "#/ui/reportedBy.ts";

import { shownColumns } from "../../overview/columnOrder.ts";
import { instant, projectOf } from "../../sessions/sessionsView.ts";
import { fileIcon, libraryPicture } from "../libraryPicture.ts";
import { kinds } from "../libraryTypes.ts";
import { pictureFrame } from "../pictureFit.ts";
import { builtInFolder, type Shelf } from "./builtInFolders.ts";
import { addressOf, nameOf, projectFolder, type RowEntry } from "./entry.ts";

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
  { column: "created", label: "Created" },
  { column: "saved", label: "Date" },
] as const;

export const sorts = [
  { by: "title", label: "Name" },
  { by: "saved", label: "Updated" },
  { by: "size", label: "Size" },
] as const;
export type Activity = Pick<LibraryRecent[number], "at" | "why">;

export const listRowSpacing = "gap-3 ps-3 md:gap-3.5 md:ps-6 max-xs:gap-1";
export const treeRowSpacing = "library-tree-row gap-2.5 max-xs:gap-1";

function pictureSizes(view: LibraryView, { paths, tile }: { paths: boolean; tile: boolean }) {
  if (view.layout === "grid") {
    if (tile) {
      return { frame: "size-6", size: "size-6 stroke-[1.9]" };
    }

    return {
      frame: "aspect-[5/3] w-full border-b border-line bg-canvas",
      size: view.smallTiles ? "size-11.5 stroke-[1.65]" : "size-15 stroke-[1.65]",
    };
  }

  if (view.compact) {
    return { frame: "size-5", size: "size-5 stroke-[2.1]" };
  }

  return paths
    ? { frame: "h-11.5 w-19 rounded-md", size: "size-7 stroke-[1.9]" }
    : { frame: "size-8.5 -ms-1.25 rounded-md", size: "size-6 stroke-[1.9]" };
}

const savedContents = ({ contents }: RowEntry) =>
  contents && "saved" in contents ? contents : null;

const activity = (entry: RowEntry, recent?: Activity) => {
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

  const saved = savedContents(entry);

  if (!recent || !saved) {
    return kinds[data.kind].name;
  }

  const { client, clientLabel, source, reportedOrigin } = saved.saved.by;

  const who = source
    ? agentNames[source.tool]
    : (reportedOrigin?.app ?? clientLabel ?? (client ? "an agent" : "you"));

  return saved.version > 1 ? `Updated by ${who}` : `Saved by ${who}`;
};

export const shelfDates = { archive: "Archived", trash: "Deleted" } satisfies Record<Shelf, string>;

export const listColumns = (paths: boolean, shelf?: Shelf) =>
  columns.map((column) => {
    if (shelf && column.column === "saved") {
      return { ...column, label: shelfDates[shelf] };
    }

    if ((shelf || !paths) && column.column === "version") {
      return { ...column, label: "Details" };
    }

    if (!paths && column.column === "saved") {
      return { ...column, label: "Updated" };
    }

    return column;
  });

export function entryColumns(view: LibraryView, paths: boolean, shelf?: Shelf) {
  const priority = [
    ["saved", 7, "w-28"],
    ["project", 9, "w-36"],
    ["version", 10, "w-40"],
    ["created", 6, "w-24"],
    ["machine", 6, "w-24"],
    ["files", 4, "w-16"],
    ["size", 4, "w-16"],
  ] as const;

  const breakpoints = [
    [36, "@xl:block", "@xl:hidden"],
    [40, "@[40rem]:block", "@[40rem]:hidden"],
    [44, "@[44rem]:block", "@[44rem]:hidden"],
    [48, "@3xl:block", "@3xl:hidden"],
    [52, "@[52rem]:block", "@[52rem]:hidden"],
    [56, "@4xl:block", "@4xl:hidden"],
    [60, "@[60rem]:block", "@[60rem]:hidden"],
    [64, "@5xl:block", "@5xl:hidden"],
    [68, "@[68rem]:block", "@[68rem]:hidden"],
    [72, "@6xl:block", "@6xl:hidden"],
    [76, "@[76rem]:block", "@[76rem]:hidden"],
    [80, "@7xl:block", "@7xl:hidden"],
    [84, "@[84rem]:block", "@[84rem]:hidden"],
  ] as const;

  const nameWidth = 12;
  const rowChrome = paths ? 13 : 19;
  const gap = paths ? 0.875 : 0.625;
  let needed = nameWidth + rowChrome;

  const fitted = priority.flatMap(([column, size, width]) => {
    if (view.hiddenColumns.includes(column)) {
      return [];
    }

    needed += size + gap;
    const [, show, hide] = breakpoints.find(([minimum]) => minimum >= needed) ?? [];

    return [{ column, width: ["shrink-0", width, show].join(" "), show, hide }];
  });

  return shownColumns(listColumns(paths, shelf), view).map((info) => ({
    ...info,
    ...fitted.find(({ column }) => column === info.column),
  }));
}

export function entryRow<M>(
  h: Html.H<M>,
  entry: RowEntry,
  options: {
    view: LibraryView;
    drawsFor?: string;
    level?: number;
    loading?: boolean;
    warm?: M | null;
    places: SessionPlaces;
    machines: readonly PicturedMachine[];
    project: string | null;
    area: MenuArea<M>;
    open: boolean;
    toggle: M | null;
    recent?: Activity;
    session?: string;
    paths: boolean;
    fullName?: boolean;
    shelf?: Shelf;
    virtual?: boolean;
    href?: string;
  },
) {
  const { view, places, project, area, open, toggle, recent, session, paths, shelf, virtual } =
    options;

  const { folder, contents, description, path, pinned, archived, match } = entry;
  const saved = savedContents(entry);
  const data = saved?.saved.by;
  const builtIn = builtInFolder(entry);
  const trashed = shelf === "trash";
  const grid = view.layout === "grid";
  const compact = !grid && view.compact;
  const tree = !grid && !paths;
  const directory = folder && !folder.keepTogether;
  const tile = Boolean(grid && !paths && directory);
  const showFolder = folder && (directory || !contents || folder.files === 0);
  const inline = tree || compact;
  const { frame, size } = pictureSizes(view, { paths, tile });
  const key = session ? "session-" + entry.id : entry.id;

  const label =
    session ??
    (paths && entry.opens ? entry.opens.name : options.fullName ? entry.name : nameOf(entry));

  const at = instant(recent?.at ?? (paths ? archived?.at : undefined) ?? entry.changedAt);

  const time = (prefix: string, date = at) =>
    date && RelativeTime(h, { key: prefix + key, props: { at: date, format: "short" } });

  const isProject = !trashed && projectFolder(entry);
  const { name: projectName, icon, group } = projectOf(places, entry.project);
  const color = group?.color ?? "blue";

  const location =
    path.slice(0, entry.opens && paths ? -1 : undefined).join(" / ") ||
    (isProject ? "Projects" : "");

  const locationLabel = location || (entry.project ? projectName : "Unsorted");

  const detail = archived?.replacement
    ? `Replaced by ${archived.replacement.title}`
    : (archived?.reason ??
      (match
        ? [match.path, match.line?.replace(/^#{1,6}\s+/u, "")].filter(Boolean).join(" · ")
        : (description ?? saved?.saved.note)));

  const count = folder?.files;

  const uncounted = builtIn?.holds === "item" && !count;
  const amount = uncounted ? "" : plural(count ?? 0, builtIn?.holds ?? "file");

  const summary = folder ? amount : activity(entry);

  const matchedPath = folder?.keepTogether && match?.path;
  const subtitle = matchedPath || (grid && !(paths && location) ? summary : location);
  const activityLabel = activity(entry, recent);
  const visibleColumns = entryColumns(view, paths || grid, shelf);
  const locationColumn = visibleColumns.find(({ column }) => column === "project");
  const activityColumn = visibleColumns.find(({ column }) => column === "version");
  const hideDate = visibleColumns.find(({ column }) => column === "saved")?.hide ?? "@xl:hidden";

  const recentDetail = locationColumn
    ? (activityColumn?.show ?? locationColumn.show)
    : "@4xl:block";

  const gridCaption =
    grid &&
    h.span
      .class("mt-1 flex text-[0.8125rem]")
      .children(
        h.span.class("truncate").children(subtitle),
        recent &&
          at &&
          h.span
            .class("relative shrink-0 whitespace-pre")
            .children(subtitle && " · ", time("subtitle-")),
      );

  const listDate =
    !grid &&
    (recent || trashed) &&
    at &&
    h.span
      .class("relative shrink-0 whitespace-nowrap text-xs", hideDate)
      .children(time("subtitle-"));

  const listCaption = h.span
    .class("flex gap-x-2 text-xs leading-4 max-xs:flex-wrap")
    .children(
      (subtitle || recent) &&
        h.span
          .class("truncate", matchedPath ? "@3xl:hidden" : (locationColumn?.hide ?? "@4xl:hidden"))
          .children(subtitle || locationLabel),
      recent &&
        activityLabel &&
        activityColumn &&
        h.span.class("truncate", activityColumn.hide).children(activityLabel),
      !compact && listDate,
    );

  const picked = (id: string, className: string) =>
    h.span
      .attr("data-color", color)
      .class("group-mark inline-flex shrink-0 align-text-bottom")
      .children(
        isProject && !icon
          ? Icon(h, FolderKanban, className)
          : PickedIcon(h, { key: id, icon, fallback: "project", className }),
      );

  const machine = data?.source?.machine ?? data?.reportedOrigin?.machine ?? null;

  const machineName = data?.source
    ? places.machines.get(data.source.machine)
    : data?.reportedOrigin && reportedMachine(data.reportedOrigin, places.machines);

  const activityIcon = recent
    ? {
        opened: Eye,
        shown: MessageSquare,
        saved: saved && saved.version > 1 ? FilePenLine : FilePlus2,
      }[recent.why]
    : contents && kinds[contents.kind].icon;

  const withIcon = (mark: ReturnType<typeof Icon<M>> | ReturnType<typeof picked>, text: string) =>
    h.span
      .class("flex min-w-0 items-center gap-1.5")
      .children(mark, h.span.class("truncate").children(text));

  const bytes = contents?.size ?? entry.size;

  const cells = {
    project:
      !builtIn &&
      withIcon(
        entry.project && !isProject
          ? picked("project-" + key, "size-4")
          : Icon(h, Folder, "size-4"),
        locationLabel,
      ),
    version:
      tree || (shelf && directory)
        ? summary
        : activityIcon && withIcon(Icon(h, activityIcon, "size-4"), activityLabel),
    machine:
      machineName &&
      MachineLabel(h, {
        key,
        id: machine,
        name: machineName,
        machines: options.machines,
        layout: "cell",
      }),
    files: folder ? amount : null,
    size: bytes === undefined ? null : formatBytes(bytes),
    saved: time("time-"),
    created: entry.createdAt && time("created-", instant(entry.createdAt)),
  };

  const ordinaryFolder = open ? FolderOpen : Folder;

  const folderIcon = builtIn?.icon ?? (folder?.opensTo ? FolderSymlink : ordinaryFolder);

  const folderPicture = () =>
    entry.icon
      ? PickedIcon(h, { key: "icon-" + key, icon: entry.icon, fallback: "group", className: size })
      : Icon(h, folderIcon, size);

  const filePicture = () =>
    contents && !saved
      ? fileIcon(h, contents.kind, size, { key: "icon-" + key, icon: entry.icon })
      : libraryPicture(
          h,
          { id: entry.id, contents: saved, ...(entry.icon && { icon: entry.icon }) },
          { compact, session: Boolean(session), size, drawsFor: options.drawsFor },
        );

  const picture = isProject
    ? picked("icon-" + key, size)
    : showFolder && !session
      ? folderPicture()
      : filePicture();

  const destination =
    !folder || builtIn || trashed ? undefined : virtual ? "project/" + entry.id : entry.id;

  const menu = !session;
  const kindColumn = recent || (tree && folder) ? undefined : activityColumn;

  const badge = [
    pinned && Icon(h, Pin, "size-3.5 shrink-0"),
    folder?.keepTogether && Icon(h, Layers, "size-3.5 shrink-0"),
  ];

  const title = h.span.class("flex min-w-0 items-center gap-1.5 max-xs:flex-wrap").children(
    h.span
      .attrs({ dir: "auto", title: entry.name })
      .class(
        "font-semibold text-ink leading-[1.375]",
        grid ? "line-clamp-2 wrap-anywhere" : "truncate",
        inline && detail && "@2xl:shrink-0 @2xl:max-w-[76%]",
      )
      .children(label),
    (!grid || tile) && badge,
    compact && listDate,
    inline &&
      detail &&
      h.span
        .class("ms-1 hidden min-w-0 truncate text-[0.8125rem] font-normal @2xl:inline")
        .children(detail),
  );

  const control =
    toggle === null
      ? h.a.attr("href", options.href ?? addressOf(entry, project))
      : h.button
          .attrs({ type: "button", "aria-expanded": open ? "true" : "false" })
          .on("click", toggle);

  const warm = options.warm;

  const row = (
    warm ? control.on("pointerenter", warm).on("focus", warm).on("pointerdown", warm) : control
  )
    .attrs({
      draggable: "false",
      "aria-label": label,
      "aria-describedby": "about-" + key,
      "aria-busy": options.loading ? "true" : undefined,
    })
    .class(
      "flex min-w-0 flex-1 items-center text-start text-ink-muted focus-visible:-outline-offset-2",
      grid
        ? tile
          ? "h-19 gap-2 ps-2 text-sm max-xs:h-auto max-xs:min-h-19"
          : "flex-col text-[0.9375rem]"
        : tree
          ? treeRowSpacing
          : listRowSpacing,
      !grid && "max-xs:h-auto max-xs:min-h-11 max-xs:py-1 max-xs:gap-1",
      !grid &&
        (compact
          ? tree
            ? "h-9 text-sm"
            : "h-11 text-[0.9375rem]"
          : tree
            ? "h-12 text-[0.9375rem]"
            : "h-17 max-md:text-[0.9375rem]"),
    )
    .children(
      h.span
        .class(
          pictureFrame,
          "relative shrink-0 text-accent-text",
          frame,
          !grid && !compact && (!tree || !showFolder) && "border border-line bg-canvas",
          session && !compact && "shadow-[2px_-2px_0_var(--color-line)]",
        )
        .children(
          picture,
          options.loading &&
            h.span
              .class("library-wait absolute inset-0 grid place-items-center bg-surface")
              .children(Icon(h, LoaderCircle, "size-4 motion-safe:animate-spin")),
        ),
      grid &&
        !tile &&
        (folder?.keepTogether || pinned) &&
        h.span
          .class("absolute start-2 top-2 flex gap-1 rounded bg-surface p-1.5 shadow-sm")
          .children(badge),
      h.span
        .class("min-w-0", grid && !tile ? "h-22 w-full px-3.5 py-3" : "flex-1")
        .children(
          title,
          grid
            ? gridCaption
            : paths && [
                detail &&
                  !compact &&
                  h.span
                    .class(
                      "hidden truncate text-[0.8125rem] leading-[1.375]",
                      recent ? recentDetail : "@3xl:block",
                    )
                    .children(detail),
                (!compact || matchedPath) && listCaption,
              ],
        ),
      h.span
        .attr("id", "about-" + key)
        .class(grid ? "sr-only" : "contents")
        .children(
          pinned && h.span.class("sr-only").children("Pinned"),
          folder?.keepTogether && h.span.class("sr-only").children("Kept together"),
          contents &&
            !directory &&
            !session &&
            h.span.class("sr-only", kindColumn?.hide).children(kinds[contents.kind].name),
          visibleColumns.map(({ column, width }) =>
            h.span
              .key(column)
              .class("hidden min-w-0 truncate text-[0.8125rem]", width)
              .children(cells[column]),
          ),
        ),
    );

  const wrapper = menu ? area(entry.id) : h.div;
  const rowMenuSize = tree && compact ? "h-9 w-11" : "size-11 max-xs:w-[44px]";

  return wrapper
    .key(key)
    .attrs({
      "data-entry": entry.id,
      "data-folder": entry.id === "projects" ? "" : destination,
      draggable: menu && !virtual && !isProject && !archived && !trashed ? "true" : undefined,
    })
    .class(
      "relative flex min-w-0 items-center hover:bg-surface-raised data-drop:bg-accent-soft",
      grid && "overflow-hidden rounded-xl border border-line bg-surface",
      !menu && (!grid || tile) && "pe-11",
    )
    .style({ "--level": String(Math.min(options.level ?? 0, 8)) })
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
            "grid shrink-0 place-items-center rounded-md text-ink-muted hover:bg-fill-hover hover:text-ink",
            grid && !tile
              ? "absolute end-1.5 top-1.5 size-8 border border-line bg-surface"
              : tile
                ? "size-9"
                : rowMenuSize,
          )
          .children(Icon(h, Ellipsis)),
    );
}
