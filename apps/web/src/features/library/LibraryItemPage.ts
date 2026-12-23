import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ArrowLeft, ChevronLeft, ChevronRight, Download } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { keepLoaded, loadedValue } from "#/rpc/keepLoaded.ts";
import { Button, Spinner } from "#/ui/Button.ts";
import { Icon } from "#/ui/Icon.ts";
import { RefreshNotice } from "#/ui/RefreshNotice.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { LibraryPreview } from "@fleetfrog/protocol/library/libraryItem";

import { CurrentPreferences } from "../preferences/PreferencesService.ts";
import { LiveProjects } from "../projects/projectCommands.ts";
import { failureOf } from "../sessions/sessionFailure.ts";
import { loadedPlaces, noPlaces } from "../sessions/sessionList.ts";
import { SearchText, Today } from "../sessions/sessionQueries.ts";
import { instant } from "../sessions/sessionsView.ts";
import { CopyLink } from "./CopyLink.ts";
import {
  downloadAddress,
  itemFacts,
  itemFiles,
  itemVersions,
  privateNote,
  type ItemVersion,
} from "./itemDetails.ts";
import { describeFailure } from "./libraryFailure.ts";
import { listArgs } from "./libraryListing.ts";
import { ReadItem, ReadNeighbours, ReadStatus, refreshItem } from "./libraryQueries.ts";
import { kinds } from "./libraryTypes.ts";
import { FilePreview, frameClass, frameSize } from "./preview/FilePreview.ts";
import { SaveItemPicture } from "./SaveItemPicture.ts";
import { unavailableNotice } from "./unavailableNotice.ts";

import type { View } from "effect/ui";

import type { ClientError } from "#/rpc/OwnerClient.ts";
import type { LibraryItem } from "@fleetfrog/protocol/library/libraryItem";

export const ItemRoute = AppRoute.subset(["LibraryItem", "LibraryVersion"]);
export type ItemRoute = typeof ItemRoute.Type;

const Message = UiSchema.TaggedEnum({
  ChoseFile: { path: Schema.String },
  Pictured: { item: LibraryPreview },
  Retried: {},
});
type Message = typeof Message.Type;

const iconButton =
  "grid size-9 shrink-0 place-items-center rounded-md text-ink-muted hover:bg-surface-raised hover:text-ink aria-disabled:pointer-events-none aria-disabled:opacity-40";

const body =
  "mx-auto grid w-full max-w-repositories gap-5 px-4 pt-5 pb-10 text-sm sm:px-8 lg:grid-cols-[minmax(0,1fr)_21rem]";

function describeMissing(error: ClientError | null) {
  if (error?._tag === "LibraryItemMissing") {
    return "This item no longer exists. It may have been deleted, or it belongs to another account.";
  }

  return error?._tag === "LibraryVersionMissing"
    ? "This version no longer exists. It may have been deleted."
    : describeFailure(error, "load this item");
}

function versionLine(
  h: Html.H<Message>,
  { item, versions }: LibraryItem,
  shown: ItemVersion,
): View.Children<Message, never> {
  const saved = instant(shown.savedAt);
  const latest = Math.max(...versions.map(({ version }) => version));

  return [
    h.span
      .key("version")
      .class("truncate")
      .children(
        `${kinds[shown.kind].name} · Version ${shown.version}`,
        saved !== null && " · saved ",
        saved !== null && RelativeTime(h, { key: "saved", props: { at: saved } }),
      ),
    shown.version < latest &&
      h.span
        .key("latest")
        .class("shrink-0 whitespace-pre")
        .children(
          " · ",
          h.a
            .attr("href", AppRoute.LibraryItem.href({ params: { item } }))
            .class("font-medium text-accent-text hover:underline")
            .children("Open the latest"),
        ),
  ];
}

function step(
  h: Html.H<Message>,
  options: { readonly label: string; readonly item: string | null; readonly forward: boolean },
) {
  const { label, item, forward } = options;

  return h.a
    .key(label)
    .attrs({
      href: item === null ? undefined : AppRoute.LibraryItem.href({ params: { item } }),
      role: "link",
      tabindex: "0",
      "aria-disabled": item === null ? "true" : undefined,
      "aria-label": label,
      title: label,
    })
    .class(iconButton)
    .children(Icon(h, forward ? ChevronRight : ChevronLeft, "size-4.5 rtl:-scale-x-100"));
}

export const LibraryItemPage = Html.component({
  name: "LibraryItemPage",
  props: Schema.Struct({
    owner: Schema.String,
    route: ItemRoute,
    overview: AppRoute.subset(["Library"]),
    text: SearchText,
  }),
  model: Schema.Null,
  message: Message,
  queries: {
    projects: { query: LiveProjects, args: ({ props }) => ({ owner: props.owner }) },
    day: { query: Today, args: () => ({}) },
    preferences: { query: CurrentPreferences, args: () => ({}) },
    status: { query: ReadStatus, args: ({ props }) => ({ owner: props.owner }) },
    item: {
      query: ReadItem,
      dropPrevious: true,
      args: ({ props: { owner, route } }) => ({ owner, ...route.params }),
    },
    neighbours: {
      query: ReadNeighbours,
      dropPrevious: true,
      args: ({ props, queries }) => {
        const listing = listArgs(props, queries);

        return listing && { ...listing, item: props.route.params.item };
      },
    },
  },
})
  .make({
    init: () => null,
    update: {
      ChoseFile: ($, { path }) =>
        $.run(Router.patchSearch(AppRoute, $.props.route, { file: path }).pipe(Command.asNoop)),
      Pictured: ($, { item }) =>
        $.run(SaveItemPicture.make({ owner: $.props.owner, ...item }).pipe(Command.asNoop)),
      Retried: ($) => $.run(refreshItem.make({})),
    },
    head: ({ queries }) => {
      const item = loadedValue(queries.item);

      return item === null ? [] : [Head.title(item.title + " · FleetFrog")];
    },
    view: (h) => {
      const { route, overview } = h.props;
      const loaded = keepLoaded(h.queries.item);
      const around = loadedValue(h.queries.neighbours);
      const unavailable = loadedValue(h.queries.status)?.unavailable ?? null;
      const available = unavailable === null;
      const places = loadedPlaces(h.queries.projects) ?? noPlaces;
      const item = AsyncResult.isSuccess(loaded) ? loaded.value : null;
      const failure = failureOf(loaded);
      const shown = item?.versions.find(({ version }) => version === item.shown.version);
      const file = item?.shown.files.find(({ path }) => path === route.search.file);
      const path = file?.path ?? item?.shown.lead.path ?? "";
      const missing = item?.shown.files.find((other) => other.path === path)?.missing ?? false;

      const download =
        item !== null && available && !missing
          ? downloadAddress(item.item, item.shown.version, path)
          : undefined;

      const position =
        around === null || around.position === null
          ? null
          : `${around.position.toLocaleString()} of ${around.total.toLocaleString()}`;

      const header = h.header
        .key("header")
        .class("border-b border-line bg-surface")
        .children(
          h.div
            .class(
              "mx-auto flex w-full max-w-repositories flex-wrap items-center gap-x-4 gap-y-2.5 px-4 py-3 text-sm sm:px-8",
            )
            .children(
              h.div.class("flex min-w-0 flex-1 basis-72 items-center gap-2").children(
                h.a
                  .attrs({
                    href: AppRoute.print(overview),
                    "aria-label": "Back to the Library",
                    title: "Back to the Library",
                  })
                  .class(iconButton + " -ms-2")
                  .children(Icon(h, ArrowLeft, "size-4.5 rtl:-scale-x-100")),
                h.div.class("min-w-0").children(
                  h.h1
                    .attrs({ tabindex: "-1", autofocus: "", dir: "auto", title: item?.title })
                    .class("truncate text-lg leading-snug font-semibold")
                    .children(
                      item?.title ?? [h.span.class("sr-only").children("Library item"), "\u00a0"],
                    ),
                  h.p
                    .class("flex text-[0.8125rem] text-ink-muted tabular-nums")
                    .children(
                      item === null || shown === undefined ? "\u00a0" : versionLine(h, item, shown),
                    ),
                ),
              ),
              h.div.class("flex flex-wrap items-center gap-2 max-sm:w-full").children(
                h.nav
                  .attr("aria-label", "Items in your list")
                  .class("flex items-center max-sm:-ms-2 max-sm:me-auto")
                  .children(
                    step(h, {
                      label: "Previous item",
                      item: around?.previous ?? null,
                      forward: false,
                    }),
                    h.span
                      .class(
                        "w-24 text-center text-[0.8125rem] leading-tight text-ink-muted tabular-nums",
                      )
                      .children(position),
                    step(h, { label: "Next item", item: around?.next ?? null, forward: true }),
                  ),
                failure === undefined && [
                  CopyLink(h, {
                    key: AppRoute.printPath(route),
                    props: {
                      item: route.params.item,
                      version: item?.shown.version ?? null,
                      file: path === item?.shown.lead.path ? null : (file?.path ?? null),
                    },
                  }),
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
        );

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
                      AppRoute.LibraryItem.href({ params: { item: route.params.item } }),
                    )
                    .class("font-medium text-accent-text hover:underline")
                    .children("Open the latest version")
                : gone
                  ? h.a
                      .attr("href", AppRoute.print(overview))
                      .class("font-medium text-accent-text hover:underline")
                      .children("Back to the Library")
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
              h.div
                .class(frameClass + frameSize + " items-center justify-center text-ink-muted")
                .children(
                  h.p.class("flex items-center gap-2").children(Spinner(h), "Loading this item…"),
                ),
            ),
        );
      }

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
            (unavailable !== null || item.trashedAt !== null) &&
              h.div
                .key("notices")
                .class("space-y-3 lg:col-span-2")
                .children(
                  unavailable !== null && unavailableNotice(h, unavailable),
                  item.trashedAt !== null &&
                    h.p
                      .key("trashed")
                      .class("rounded-lg bg-changes-soft px-4 py-2.5 text-changes")
                      .children("This item is in the trash."),
                ),
            FilePreview(h, {
              key: `${item.item}-${item.shown.version}`,
              props: {
                item: item.item,
                title: item.title,
                kind: shown.kind,
                version: item.shown.version,
                path,
                files: item.shown.files,
                available,
                wantsPicture:
                  !item.shown.preview && item.trashedAt === null && path === item.shown.lead.path,
              },
              onEmit: {
                ChoseFile: (chosen) => Message.ChoseFile({ path: chosen.path }),
                Pictured: ({ image }) =>
                  Message.Pictured({
                    item: { item: item.item, version: item.shown.version, image },
                  }),
              },
            }),
            h.aside
              .key("details")
              .attr("aria-label", "About this item")
              .class(
                "min-w-0 space-y-4 wrap-anywhere sm:max-lg:grid sm:max-lg:grid-cols-2 sm:max-lg:items-start sm:max-lg:gap-4 sm:max-lg:space-y-0",
              )
              .children(
                itemFacts(h, { item, shown, places }),
                itemFiles(h, {
                  item,
                  path,
                  available,
                  onChoose: (chosen) => Message.ChoseFile({ path: chosen }),
                }),
                itemVersions(h, item),
                privateNote(h),
              ),
          ),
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
      SaveItemPicture.layer,
    ]),
  );
