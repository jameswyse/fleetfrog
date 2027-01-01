import { Array as Arr, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head, Router, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { ArrowLeft, ChevronLeft, ChevronRight, Download, Pencil, Plus } from "lucide";

import { AppRoute, libraryTrashHref } from "#/app/routes.ts";
import { MachineIcons } from "#/rpc/Hub.ts";
import { keepLoaded, loadedValue } from "#/rpc/keepLoaded.ts";
import { backToList } from "#/ui/backToList.ts";
import { Button } from "#/ui/Button.ts";
import { Icon } from "#/ui/Icon.ts";
import { pageLoadingMark, paneLoadingMark } from "#/ui/Loading.ts";
import { PickedIcon } from "#/ui/PickedIcon.ts";
import { RefreshNotice } from "#/ui/RefreshNotice.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { mediaTypeOf } from "@fleetfrog/protocol/library/libraryFiles";
import {
  libraryFileAddress,
  libraryFolderAddress,
  LibraryPreview,
  LibraryTarget,
  type LibraryItem,
} from "@fleetfrog/protocol/library/libraryItem";

import { CurrentPreferences } from "../preferences/PreferencesService.ts";
import { openedFrom } from "../projects/openedFrom.ts";
import { libraryTab } from "../projects/OpenProjectList.ts";
import { LiveProjects } from "../projects/projectCommands.ts";
import { failureOf } from "../sessions/sessionFailure.ts";
import { loadedPlaces } from "../sessions/sessionList.ts";
import { SearchText, Today } from "../sessions/sessionQueries.ts";
import { instant } from "../sessions/sessionsView.ts";
import { AddItem, Saving } from "./adding/AddItem.ts";
import { ArchiveItem } from "./archive/ArchiveItem.ts";
import { archiveNotice } from "./archive/archiveNotice.ts";
import { ArchiveChange, ArchiveOutcome, ChangeArchive } from "./archive/ChangeArchive.ts";
import { Entry, nameOf } from "./browse/entry.ts";
import { EntryActions } from "./browse/EntryActions.ts";
import { CopyLink } from "./CopyLink.ts";
import {
  downloadAddress,
  itemFacts,
  itemFiles,
  privateNote,
  type ItemVersion,
} from "./itemDetails.ts";
import { describeMissing } from "./libraryFailure.ts";
import { kindLabel, saverName } from "./libraryLabels.ts";
import { isGrouped, listArgs, withinProject } from "./libraryListing.ts";
import { ReadItem, ReadNeighbours, ReadStatus, refreshItem, typedText } from "./libraryQueries.ts";
import { OpenItemTab, standaloneAddress } from "./OpenItemTab.ts";
import { barButton, FilePreview, loadingFrame } from "./preview/FilePreview.ts";
import { addressIn } from "./preview/fileVersions.ts";
import { leaveFullscreen } from "./preview/fillScreen.ts";
import { previewNotice } from "./preview/previewNotice.ts";
import { ReadingPosition, readPosition } from "./preview/readingPosition.ts";
import { SaveItemPicture } from "./SaveItemPicture.ts";
import { DeleteItem } from "./trash/DeleteItem.ts";
import { RestoreItem } from "./trash/RestoreItem.ts";
import { unavailableNotice } from "./unavailableNotice.ts";
import { isLatest, versionHistory, versionMark } from "./versionHistory.ts";

import type { View } from "effect/ui";

import type { OpenedFrom } from "../projects/openedFrom.ts";

const LazyTextEditor = Component.lazy("TextEditor", () =>
  import("./editing/TextEditor.ts").then((module) => module.TextEditor),
);

const ItemRoute = AppRoute.subset(["LibraryItem", "LibraryVersion"]);
type ItemRoute = typeof ItemRoute.Type;

const recentOrder = (props: {
  recent?: readonly string[];
  text: typeof SearchText.Type;
  route: ItemRoute;
  inFolder?: boolean;
}) =>
  !props.inFolder && !props.route.search.project && !typedText(props.text)
    ? props.recent
    : undefined;

function neighboursIn(ids: readonly string[], item: string) {
  const index = ids.indexOf(item);

  return index < 0
    ? null
    : { previous: ids[index - 1], next: ids[index + 1], position: index + 1, total: ids.length };
}

const Message = UiSchema.TaggedEnum({
  Opened: {},
  ChoseFile: { path: Schema.String },
  Pictured: { item: LibraryPreview },
  Edited: { path: Schema.String },
  Located: { path: Schema.String, position: ReadingPosition },
  SavedText: { version: Schema.Int },
  ClosedEditor: {},
  Retried: {},
  Deleted: { target: LibraryTarget },
  RequestedRestore: { target: LibraryTarget },
  Restored: {},
  ClosedRestore: { problem: Schema.NullOr(Schema.String) },
  Archived: {},
  RequestedUnarchive: {},
  Unarchived: { outcome: ArchiveOutcome },
  ToggledHistory: { open: Schema.Boolean },
  ChoseAdd: { saving: Saving.cases.Version },
  OpenedAdd: { saving: Saving.cases.Version },
  ClosedAdd: {},
  ChangedVersion: {},
  LeftItem: {},
  Added: {},
});
type Message = typeof Message.Type;

const iconButton =
  "grid size-9 shrink-0 place-items-center rounded-md text-ink-muted hover:bg-surface-raised hover:text-ink aria-disabled:pointer-events-none aria-disabled:opacity-40";

const latestOf = ({ params: { item }, search }: ItemRoute) =>
  AppRoute.LibraryItem({ params: { item }, search: openedFrom(search.project) });

const atStart = { progress: 0, excerpt: "" };

const heading = Html.ref("Library item title", "h1");

const focusHeading = HtmlCommand.focus(heading, () => Component.noop);

const historyButton = Html.ref("Library item history", "button");

const focusHistory = HtmlCommand.focus(historyButton, () => Component.noop);

const body =
  "mx-auto grid w-full max-w-repositories gap-5 px-4 pt-5 pb-10 text-sm sm:px-8 lg:grid-cols-[minmax(0,1fr)_21rem]";

function versionLine(h: Html.H<Message>, shown: ItemVersion): View.Children<Message, never> {
  const saved = instant(shown.savedAt);

  return [
    `${kindLabel(shown)} · Version ${shown.version}`,
    saved !== null && " · saved ",
    saved !== null && RelativeTime(h, { key: "saved", props: { at: saved } }),
  ];
}

function latestLink(h: Html.H<Message>, item: LibraryItem, search: OpenedFrom) {
  return (
    !isLatest(item) &&
    h.a
      .key("view-latest")
      .attr("href", AppRoute.LibraryItem.href({ params: { item: item.item }, search }))
      .class(
        "relative shrink-0 max-lg:ms-2.5 text-[0.8125rem] font-medium whitespace-nowrap text-accent-text after:absolute after:-inset-x-1 after:-inset-y-3 hover:underline",
      )
      .children("View latest")
  );
}

function step(
  h: Html.H<Message>,
  options: {
    readonly label: string;
    readonly item: string | null;
    readonly search: OpenedFrom;
    readonly forward: boolean;
  },
) {
  const { label, item, search, forward } = options;

  return h.a
    .key(label)
    .attrs({
      href: item === null ? undefined : AppRoute.LibraryItem.href({ params: { item }, search }),
      role: "link",
      tabindex: "0",
      "aria-disabled": item === null ? "true" : undefined,
      "aria-label": label,
      title: label,
    })
    .class(iconButton)
    .children(Icon(h, forward ? ChevronRight : ChevronLeft, "size-4.5 rtl:-scale-x-100"));
}

function trashNotice(
  h: Html.H<Message>,
  target: LibraryTarget,
  {
    justDeleted,
    problem,
    restoring,
  }: {
    readonly justDeleted: boolean;
    readonly problem: string | null;
    readonly restoring: boolean;
  },
) {
  return h.div
    .key("trashed")
    .class(
      "flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg bg-changes-soft px-4 py-2 text-changes",
    )
    .children(
      h.p
        .attr("role", "status")
        .class("min-w-0 flex-1 basis-56")
        .children(
          problem ?? [
            target.version === null
              ? "This item is in the "
              : `Version ${target.version} is in the `,
            h.a
              .attr("href", libraryTrashHref)
              .class("font-medium underline underline-offset-2")
              .children("trash"),
            ", where it stays for 30 days.",
          ],
        ),
      Button(h, {
        disabled: restoring,
        focusableWhenDisabled: true,
        onPress: Message.RequestedRestore({ target }),
      }).children(justDeleted ? "Undo" : "Restore"),
    );
}

export const LibraryItemPage = Html.component({
  name: "LibraryItemPage",
  props: Schema.Struct({
    owner: Schema.String,
    route: ItemRoute,
    inFolder: Schema.optionalKey(Schema.Boolean),
    entry: Schema.optionalKey(Entry),
    icon: Schema.optionalKey(Schema.String),
    overview: AppRoute.subset(["Library"]),
    text: SearchText,
    recent: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
  model: Schema.Struct({
    opened: Schema.Boolean,
    deleted: Schema.NullOr(LibraryTarget),
    restoring: Schema.NullOr(LibraryTarget),
    problem: Schema.NullOr(Schema.String),
    history: Schema.Boolean,
    adding: Schema.NullOr(Saving.cases.Version),
    position: ReadingPosition,
    editing: Schema.NullOr(
      Schema.Struct({
        path: Schema.String,
        fileId: Schema.optionalKey(Schema.String),
        saved: Schema.NullOr(Schema.Int),
      }),
    ),
  }),
  message: Message,
  queries: {
    icons: { query: MachineIcons, args: () => ({}) },
    projects: { query: LiveProjects, args: ({ props }) => ({ owner: props.owner }) },
    day: { query: Today, args: () => ({}) },
    preferences: { query: CurrentPreferences, args: () => ({}) },
    status: { query: ReadStatus, args: ({ props }) => ({ owner: props.owner }) },
    item: {
      query: ReadItem,
      dropPrevious: true,
      args: ({ props: { owner, route } }) => ({ owner, ...route.params }),
      onChange: (result) => (AsyncResult.isInitial(result) ? undefined : Message.Opened()),
    },
    neighbours: {
      query: ReadNeighbours,
      dropPrevious: true,
      args: ({ props, queries }) => {
        const { directory, browse, pinned, authors } = props.overview.search;

        if (
          recentOrder(props) ||
          props.inFolder ||
          directory ||
          browse ||
          pinned ||
          authors?.length
        ) {
          return undefined;
        }

        const { item } = props.route.params;
        const opened = { ...props, project: props.route.search.project ?? null };
        const listing = listArgs(opened, queries);

        if (listing === undefined || !isGrouped(opened)) {
          return listing && { ...listing, item };
        }

        const shown = loadedValue(queries.item);

        return shown?.item === item
          ? { ...withinProject(listing, shown.project), item }
          : undefined;
      },
    },
  },
})
  .make({
    init: () => ({
      opened: false,
      deleted: null,
      restoring: null,
      problem: null,
      history: false,
      adding: null,
      position: atStart,
      editing: null,
    }),
    onPropsChange: ({ route }, previous) => {
      if (route.params.item !== previous.route.params.item) {
        return Message.LeftItem();
      }

      return AppRoute.printPath(route) === AppRoute.printPath(previous.route)
        ? undefined
        : Message.ChangedVersion();
    },
    update: {
      Opened: ($) => {
        const { editing } = $.model;
        const version = loadedValue($.queries.item)?.shown.version ?? 0;

        return $.evolve({
          opened: true,
          editing: editing !== null && version >= (editing.saved ?? Infinity) ? null : editing,
        });
      },
      ChoseFile: ($, { path }) =>
        $.evolve({ position: atStart })
          .run(
            Router.replace(AppRoute, {
              ...$.props.route,
              search: { ...$.props.route.search, file: path },
            }).pipe(Command.asNoop),
          )
          .run(focusHeading),
      Pictured: ($, { item }) =>
        $.run(SaveItemPicture.make({ owner: $.props.owner, ...item }).pipe(Command.asNoop)),
      Edited: ($, { path }) =>
        $.run(
          Command.map(readPosition.make({}), (position) => Message.Located({ path, position })),
        ),
      Located: ($, { path, position }) => {
        const fileId = loadedValue($.queries.item)?.shown.files.find(
          (file) => file.path === path,
        )?.id;

        return $.evolve({ position, editing: { path, ...(fileId && { fileId }), saved: null } });
      },
      SavedText: ($, { version }) =>
        $.evolve({ editing: (editing) => editing && { ...editing, saved: version } }).run(
          refreshItem.make({}),
        ),
      ClosedEditor: ($) => $.evolve({ editing: null }).run(focusHeading),
      Retried: ($) => $.run(refreshItem.make({})),
      Deleted: ($, { target }) => {
        const { route } = $.props;
        const change = $.evolve({ deleted: target, problem: null }).run(focusHeading);

        return route._tag === "LibraryVersion" && route.params.version === target.version
          ? change.run(Router.replace(AppRoute, latestOf(route)).pipe(Command.asNoop))
          : change;
      },
      RequestedRestore: ($, { target }) => $.evolve({ restoring: target, problem: null }),
      Restored: ($) => $.evolve({ restoring: null, deleted: null }).run(focusHeading),
      ClosedRestore: ($, { problem }) => $.evolve({ restoring: null, problem }),
      Archived: ($) => $.evolve({ problem: null }).run(focusHeading),
      RequestedUnarchive: ($) => {
        const { owner, route } = $.props;

        return $.evolve({ problem: null }).run(
          Command.map(
            ChangeArchive.make({
              owner,
              change: ArchiveChange.Restore({ item: route.params.item }),
            }),
            (outcome) => Message.Unarchived({ outcome }),
          ),
        );
      },
      Unarchived: ($, { outcome }) =>
        ArchiveOutcome.match(outcome, {
          Changed: () => $.run(focusHeading),
          Refused: ({ message }) => $.evolve({ problem: message }),
        }),
      ToggledHistory: ($, { open }) => $.evolve({ history: open }),
      ChoseAdd: ($, { saving }) =>
        $.evolve({ history: false }).run(
          Command.map(leaveFullscreen.make({}), () => Message.OpenedAdd({ saving })),
        ),
      OpenedAdd: ($, { saving }) => $.evolve({ adding: saving }),
      ClosedAdd: ($) => $.evolve({ adding: null }).run(focusHistory),
      ChangedVersion: ($) => $.evolve({ restoring: null, problem: null, history: false }),
      LeftItem: ($) =>
        $.evolve({
          restoring: null,
          history: false,
          adding: null,
          position: atStart,
          editing: null,
        }),
      Added: ($) => {
        const { route } = $.props;
        const added = $.evolve({ adding: null }).run(focusHeading);

        return route._tag === "LibraryVersion"
          ? added.run(Router.push(AppRoute, latestOf(route)).pipe(Command.asNoop))
          : added;
      },
    },
    head: ({ props, queries }) => {
      const item = loadedValue(queries.item);

      if (item === null) {
        return [];
      }

      return [Head.title(props.route.search.standalone ? item.title : item.title + " · FleetFrog")];
    },
    view: (h, model) => {
      const { opened, deleted, restoring, problem, history, adding, editing } = model;
      const { position: reading } = model;
      const { owner, route, overview, icon } = h.props;
      const { standalone, ...normalSearch } = route.search;
      const { project } = normalSearch;
      const search = openedFrom(project);

      const back =
        project === undefined
          ? { href: AppRoute.print(overview), label: "Back to the Library" }
          : {
              href: AppRoute.print(libraryTab(project, overview.search)),
              label: "Back to project",
            };

      const loaded = keepLoaded(h.queries.item);
      const order = recentOrder(h.props);

      const around = order
        ? neighboursIn(order, route.params.item)
        : loadedValue(h.queries.neighbours);

      const unavailable = loadedValue(h.queries.status)?.unavailable ?? null;
      const available = unavailable === null;
      const places = loadedPlaces(h.queries.projects);
      const item = AsyncResult.isSuccess(loaded) ? loaded.value : null;
      const failure = failureOf(loaded);

      const shown =
        item?.trashedVersion ??
        item?.versions.find(({ version }) => version === item.shown.version);

      const file = item?.shown.files.find(({ path }) => path === route.search.file);
      const path = file?.path ?? item?.shown.lead.path ?? "";
      const missing = item?.shown.files.find((other) => other.path === path)?.missing ?? false;

      const download =
        item !== null && available && !missing
          ? h.props.entry?.folder?.keepTogether
            ? libraryFolderAddress(item.item, item.shown.version)
            : downloadAddress(item.item, item.shown.version, path)
          : undefined;

      const position =
        around === null || around.position === null
          ? null
          : `${around.position.toLocaleString()} of ${around.total.toLocaleString()}`;

      const inTrash = Boolean(item?.trashedAt ?? item?.trashedVersion);
      const current = item !== null && !inTrash && item.archived === undefined;

      const editedPath =
        editing === null ||
        item === null ||
        route._tag === "LibraryVersion" ||
        (editing.saved !== null && item.shown.version >= editing.saved)
          ? null
          : editing.path;

      const historyOf = (opensFrom: { readonly compact: boolean; readonly triggerClass: string }) =>
        item !== null &&
        editedPath === null &&
        versionHistory(h, {
          ...opensFrom,
          triggerRef: historyButton,
          item,
          search,
          open: history,
          comparable: !inTrash,
          onOpenChange: (open) => Message.ToggledHistory({ open }),
          action:
            current &&
            Button(h, {
              size: "compact",
              tone: "quiet",
              disabled: !available,
              onPress: Message.ChoseAdd({
                saving: Saving.Version({
                  item: item.item,
                  expectedVersion: item.versions[0].version,
                  severalFiles: item.versions[0].files > 1,
                  inFolders: item.shown.files.some((other) => other.path.includes("/")),
                }),
              }),
            }).children(Icon(h, Plus), "Add version"),
        });

      const header =
        !standalone &&
        (h.props.inFolder
          ? h.h1.ref(heading).class("sr-only").attrs({ tabindex: "-1" }).children("Preview")
          : h.header
              .key("header")
              .class("border-b border-line bg-surface")
              .children(
                h.div
                  .class(
                    "mx-auto flex w-full max-w-repositories flex-wrap items-center gap-x-4 gap-y-2.5 px-4 py-3 text-sm sm:px-8",
                  )
                  .children(
                    h.div
                      .class(
                        "flex min-w-0 flex-1 basis-72 items-center gap-2 max-xs:flex-col max-xs:items-start",
                      )
                      .children(
                        h.a
                          .attrs({
                            href: back.href,
                            "aria-label": back.label,
                            title: back.label,
                          })
                          .class(iconButton + " -ms-2")
                          .onMount(backToList())
                          .children(Icon(h, ArrowLeft, "size-4.5 rtl:-scale-x-100")),
                        icon &&
                          PickedIcon(h, {
                            key: "icon",
                            icon,
                            fallback: "file",
                            className: "size-6 text-accent-text",
                          }),
                        h.div.class("max-w-full min-w-0").children(
                          h.div.class("lg:flex lg:items-center lg:gap-2.5").children(
                            h.h1
                              .ref(heading)
                              .attrs({
                                tabindex: "-1",
                                autofocus: "",
                                dir: "auto",
                                title: item?.title,
                              })
                              .class(
                                "text-lg leading-snug font-semibold max-lg:me-2.5 max-lg:inline max-lg:wrap-anywhere max-xs:wrap-break-word lg:truncate",
                              )
                              .children(
                                (h.props.entry ? nameOf(h.props.entry) : item?.title) ?? [
                                  h.span.class("sr-only").children("Library item"),
                                  "\u00a0",
                                ],
                              ),
                            item !== null &&
                              shown !== undefined && [
                                versionMark(h, item),
                                latestLink(h, item, search),
                              ],
                          ),
                          h.p
                            .class("text-[0.8125rem] text-ink-muted tabular-nums lg:truncate")
                            .children(shown === undefined ? "\u00a0" : versionLine(h, shown)),
                        ),
                      ),
                    h.div.class("flex flex-wrap items-center gap-2 max-sm:w-full").children(
                      around &&
                        h.nav
                          .attr("aria-label", "Items in your list")
                          .class("flex items-center max-sm:-ms-2 max-sm:me-auto")
                          .children(
                            step(h, {
                              label: "Previous item",
                              item: around.previous ?? null,
                              search,
                              forward: false,
                            }),
                            h.span
                              .class(
                                "w-24 text-center max-sm:w-auto text-[0.8125rem] leading-tight text-ink-muted tabular-nums",
                              )
                              .children(position),
                            step(h, {
                              label: "Next item",
                              item: around.next ?? null,
                              search,
                              forward: true,
                            }),
                          ),
                      failure === undefined && [
                        historyOf({
                          compact: false,
                          triggerClass:
                            "inline-flex min-h-9 items-center gap-2 rounded-md border border-line bg-surface px-3 text-sm font-medium whitespace-nowrap hover:bg-surface-raised",
                        }),
                        CopyLink(h, {
                          key: AppRoute.printPath(route),
                          props: {
                            item: route.params.item,
                            version: item?.shown.version ?? null,
                            file: path === item?.shown.lead.path ? null : (file?.path ?? null),
                          },
                        }),
                        item &&
                          OpenItemTab(
                            h,
                            standaloneAddress(route.params.item, {
                              ...(route._tag === "LibraryVersion" && {
                                version: route.params.version,
                              }),
                              ...(route.search.file && { file: route.search.file }),
                            }),
                          ),
                        h.a
                          .key("download")
                          .attrs({
                            href: download,
                            rel: "external",
                            download: "",
                            role: "link",
                            "aria-disabled": download === undefined ? "true" : undefined,
                            title: path || undefined,
                          })
                          .class(
                            "inline-flex min-h-9 items-center gap-2 rounded-md bg-accent px-3 font-medium whitespace-nowrap text-accent-ink hover:bg-accent-hover aria-disabled:pointer-events-none aria-disabled:opacity-60",
                          )
                          .children(
                            Icon(h, Download),
                            h.span.class("max-sm:sr-only").children("Download"),
                          ),
                      ],
                    ),
                  ),
              ));

      const status = h.p
        .key("status")
        .attr("role", "status")
        .class("sr-only")
        .children(item !== null && position !== null && `${item.title}, ${position}`);

      if (failure !== undefined) {
        const gone =
          failure?._tag === "LibraryItemMissing" || failure?._tag === "LibraryVersionMissing";

        return h.div(
          header,
          status,
          h.div
            .key("failure")
            .class(
              "mx-auto flex max-w-md flex-col items-center gap-4 px-4 py-20 text-center text-sm",
            )
            .children(
              h.p.attr("role", "alert").children(describeMissing(failure)),
              failure?._tag === "LibraryVersionMissing"
                ? h.a
                    .attr(
                      "href",
                      AppRoute.LibraryItem.href({ params: { item: route.params.item }, search }),
                    )
                    .class("font-medium text-accent-text hover:underline")
                    .children("Open the latest version")
                : gone
                  ? h.a
                      .attr("href", back.href)
                      .class("font-medium text-accent-text hover:underline")
                      .children(back.label)
                  : Button(h, { onPress: Message.Retried() }).children("Try again"),
            ),
        );
      }

      if (item === null || shown === undefined) {
        return h.div(
          header,
          status,
          h.div
            .key("body")
            .class(body)
            .children(
              loadingFrame(
                h,
                opened ? paneLoadingMark(h, "Hub", "size-full") : pageLoadingMark(h, "Hub"),
              ),
            ),
        );
      }

      const trashed = inTrash
        ? { item: item.item, version: item.trashedAt === null ? shown.version : null }
        : deleted !== null &&
            deleted.item === item.item &&
            !item.versions.some(({ version }) => version === deleted.version)
          ? deleted
          : null;

      const archived = inTrash ? undefined : item.archived;

      const filePreview = FilePreview(h, {
        key: AppRoute.printPath(route),
        props: {
          owner,
          progress: route._tag === "LibraryItem" ? reading.progress : 0,
          ...(standalone && { standaloneFrom: AppRoute.print({ ...route, search: normalSearch }) }),
          editable: !standalone && current && available && route._tag === "LibraryItem",
          item: item.item,
          title: item.title,
          ...(icon && { icon }),
          kind: shown.kind,
          version: item.shown.version,
          lastVersion: item.lastVersion ?? item.shown.version,
          versions: item.versions.map(({ version }) => version),
          savedBy: saverName(shown),
          savedAt: instant(shown.savedAt),
          path,
          files: item.shown.files,
          available,
          wantsPicture:
            !standalone && !item.shown.preview && !inTrash && path === item.shown.lead.path,
        },
        ...(h.props.inFolder && {
          slots: {
            status: versionMark(h, item),
            actions: historyOf({ compact: true, triggerClass: barButton }),
          },
        }),
        onEmit: {
          ChoseFile: (chosen) => Message.ChoseFile({ path: chosen.path }),
          Edited: (edited) => Message.Edited({ path: edited.path }),
          Pictured: ({ image }) =>
            Message.Pictured({
              item: { item: item.item, version: item.shown.version, image },
            }),
        },
      });

      if (standalone) {
        return filePreview;
      }

      const editorFile = addressIn(item.item, item.shown.version, new Map());

      const editedFile =
        item.shown.files.find(
          (other) =>
            other.path === editedPath &&
            !other.missing &&
            (!editing?.fileId || other.id === editing.fileId),
        ) ?? null;

      return h.div(
        header,
        status,
        RefreshNotice(h, {
          subject: "this item",
          results: [h.queries.item],
          onRetry: Message.Retried(),
        }),
        h.div
          .key("body")
          .class(body)
          .children(
            (unavailable !== null || trashed !== null || archived !== undefined) &&
              h.div
                .key("notices")
                .class("space-y-3 lg:col-span-2")
                .children(
                  unavailable !== null && unavailableNotice(h, unavailable),
                  trashed !== null &&
                    trashNotice(h, trashed, {
                      justDeleted: !inTrash,
                      problem,
                      restoring: restoring !== null,
                    }),
                  archived !== undefined &&
                    archiveNotice(h, {
                      archived,
                      search,
                      restoring: h.isRunning(ChangeArchive),
                      problem,
                      onRestore: Message.RequestedUnarchive(),
                    }),
                ),
            editing !== null && editedPath !== null
              ? LazyTextEditor(h, {
                  key: "editor",
                  props: {
                    place: {
                      owner,
                      item: item.item,
                      path: editedPath,
                      ...(editing.fileId && { fileId: editing.fileId }),
                    },
                    position: reading,
                    latest: editedFile && {
                      version: item.shown.version,
                      sha256: editedFile.sha256,
                      size: editedFile.size,
                      address: libraryFileAddress(item.item, item.shown.version, editedPath),
                    },
                    files: Arr.map(item.shown.files, (source) => ({
                      ...editorFile(source),
                      sha256: source.sha256,
                    })),
                    drawn: mediaTypeOf(editedPath) === "text/markdown",
                    locked: !current,
                  },
                  onEmit: {
                    Saved: ({ version }) => Message.SavedText({ version }),
                    Closed: () => Message.ClosedEditor(),
                  },
                  fallback: ({ _tag }) =>
                    loadingFrame(
                      h,
                      _tag === "Failure"
                        ? previewNotice(
                            h,
                            Pencil,
                            "The editor didn’t load",
                            "Reload the page to try again.",
                            Button(h, { onPress: Message.ClosedEditor() }).children("Close editor"),
                          )
                        : paneLoadingMark(h, "Page"),
                    ),
                })
              : filePreview,
            editedPath === null &&
              h.aside
                .key("details")
                .attr("aria-label", "About this item")
                .class(
                  "min-w-0 space-y-4 wrap-anywhere max-xs:wrap-break-word sm:max-lg:grid sm:max-lg:grid-cols-2 sm:max-lg:items-start sm:max-lg:gap-4 sm:max-lg:space-y-0",
                )
                .children(
                  itemFacts(h, {
                    item,
                    shown,
                    places,
                    search,
                    icons: loadedValue(h.queries.icons) ?? [],
                  }),
                  itemFiles(h, {
                    item,
                    path,
                    available,
                    onChoose: (chosen) => Message.ChoseFile({ path: chosen }),
                  }),
                  privateNote(h),
                  h.div
                    .key("actions")
                    .class("flex flex-wrap items-start gap-1")
                    .children(
                      current &&
                        h.props.entry &&
                        EntryActions(h, {
                          key: item.item,
                          props: {
                            owner,
                            entry: h.props.entry,
                            projects: places
                              ? [...places.projects].map(([id, { name }]) => ({ id, name }))
                              : [],
                          },
                        }),
                      current &&
                        ArchiveItem(h, {
                          key: "archive",
                          props: { owner, item: item.item },
                          onEmit: { Archived: () => Message.Archived() },
                        }),
                      !inTrash &&
                        DeleteItem(h, {
                          key: "delete",
                          props: {
                            owner,
                            item: item.item,
                            version: item.versions.length > 1 ? shown.version : null,
                          },
                          onEmit: { Deleted: ({ target }) => Message.Deleted({ target }) },
                        }),
                    ),
                ),
          ),
        restoring &&
          restoring.item === item.item &&
          RestoreItem(h, {
            key: "restore",
            props: {
              owner,
              target: restoring,
              name:
                restoring.version === null
                  ? item.title
                  : `version ${restoring.version} of ${item.title}`,
            },
            onEmit: {
              Restored: () => Message.Restored(),
              Cancelled: () => Message.ClosedRestore({ problem: null }),
              Failed: (refusal) => Message.ClosedRestore({ problem: refusal.problem }),
            },
          }),
        adding !== null &&
          AddItem(h, {
            key: "add-version",
            props: {
              owner,
              largest: loadedValue(h.queries.status)?.maximumFileBytes ?? null,
              saving: adding,
            },
            onEmit: { Closed: () => Message.ClosedAdd(), Added: () => Message.Added() },
          }),
      );
    },
  })
  .pipe(
    Component.provide([
      LiveProjects.layer,
      Today.layer,
      ReadItem.layer,
      ReadNeighbours.layer,
      ReadStatus.layer,
      ChangeArchive.layer,
      SaveItemPicture.layer,
    ]),
  );
