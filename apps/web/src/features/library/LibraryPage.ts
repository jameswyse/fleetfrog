import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { loadedValue } from "#/rpc/keepLoaded.ts";

import { listedIn, OpenProjectList, projectLibrary } from "../projects/OpenProjectList.ts";
import { noText } from "../sessions/sessionList.ts";
import { SearchText } from "../sessions/sessionQueries.ts";
import { downloadOf } from "./browse/entry.ts";
import { OpenEntry, MarkOpened } from "./browse/treeQueries.ts";
import { LibraryComparePage } from "./compare/LibraryComparePage.ts";
import { LibraryPatch } from "./libraryFilters.ts";
import { LibraryItemPage } from "./LibraryItemPage.ts";
import { LibraryOverview } from "./LibraryOverview.ts";
import { ListedLibrary, OpenLibraryList, Searched } from "./OpenLibraryList.ts";

export const LibraryPageRoute = AppRoute.subset([
  "Library",
  "LibraryItem",
  "LibraryVersion",
  "LibraryCompare",
]);
export type LibraryPageRoute = typeof LibraryPageRoute.Type;

const Message = UiSchema.TaggedEnum({
  Searched: { text: SearchText },
  Narrowed: { search: LibraryPatch },
  Moved: {},
  EnteredFolder: { id: Schema.String, draft: Schema.optionalKey(Schema.String) },
});

const Props = Schema.Struct({ route: LibraryPageRoute, owner: Schema.String });

function recordOpen({ route, owner }: typeof Props.Type) {
  return route._tag === "LibraryItem" || route._tag === "LibraryVersion"
    ? [MarkOpened.make({ owner, id: route.params.item }).pipe(Command.asNoop)]
    : [];
}

const OpenPage = Html.component({
  name: "OpenLibraryPage",
  props: Schema.Struct({ ...Props.fields, listed: ListedLibrary }),
  model: Schema.Null,
  message: Message,
  reads: { open: OpenProjectList },
  queries: {
    landing: {
      query: OpenEntry,
      dropPrevious: true,
      args: ({ props: { owner, route }, queries }) => {
        const folder = loadedValue(queries.entry)?.entry.folder;

        return route._tag === "LibraryItem" && folder?.opensTo && !folder.keepTogether
          ? { owner, id: folder.opensTo }
          : undefined;
      },
    },
    entry: {
      query: OpenEntry,
      onChange: (result) =>
        AsyncResult.isSuccess(result) &&
        result.value.entry.folder &&
        !result.value.entry.folder.opensTo &&
        !result.waiting
          ? Message.EnteredFolder({
              id: result.value.entry.id,
              ...(result.value.draft && { draft: result.value.draft }),
            })
          : undefined,
      dropPrevious: true,
      args: ({ props: { owner, route } }) =>
        route._tag === "LibraryItem" || route._tag === "LibraryVersion"
          ? {
              owner,
              id: route.params.item,
              ...(route._tag === "LibraryVersion" && { version: route.params.version }),
            }
          : undefined,
    },
  },
  children: ({ props: { route, owner, listed } }) => ({
    overview: Component.child(LibraryOverview, {
      props: {
        owner,
        overview: route._tag === "Library" ? route : listed.overview,
        shown: route._tag === "Library",
        ...(route._tag === "LibraryItem" && { openItem: route.params.item }),
        text: listed.text,
        project: null,
      },
      onEmit: (event) => event,
    }),
  }),
})
  .make({
    init: ($) => $.set(null).run(...recordOpen($.props)),
    onPropsChange: ({ route }, previous) =>
      AppRoute.printPath(route) !== AppRoute.printPath(previous.route)
        ? Message.Moved()
        : undefined,
    update: {
      EnteredFolder: ($, { id, draft }) => {
        const { route } = $.props;
        const opened = loadedValue($.queries.entry);

        if (
          route._tag !== "LibraryItem" ||
          route.params.item !== id ||
          route.search.file ||
          (route.search.standalone && opened?.entry.folder?.keepTogether && opened.shown !== null)
        ) {
          return $.model;
        }

        return $.run(
          Router.replace(
            AppRoute,
            draft
              ? AppRoute.LibraryItem({
                  params: { item: id },
                  search: { ...route.search, file: draft },
                })
              : AppRoute.Library({ search: { directory: id } }),
          ).pipe(Command.asNoop),
        );
      },
      Moved: ($) => $.run(...recordOpen($.props)),
      Searched: ($, { text }) => {
        const changed = $.send(
          OpenLibraryList,
          Searched({
            text,
            ...($.props.route._tag === "LibraryItem" && { directory: $.props.route.params.item }),
          }),
        );

        return $.props.route._tag === "LibraryItem"
          ? changed.run(
              Router.push(
                AppRoute,
                AppRoute.Library({ search: { directory: $.props.route.params.item } }),
              ).pipe(Command.asNoop),
            )
          : changed;
      },
      Narrowed: ($, { search }) =>
        $.props.route._tag === "Library"
          ? $.run(Router.patchSearch(AppRoute, $.props.route, search).pipe(Command.asNoop))
          : $.props.route._tag === "LibraryItem"
            ? $.run(
                Router.patchSearch(
                  AppRoute,
                  AppRoute.Library({ search: { directory: $.props.route.params.item } }),
                  search,
                ).pipe(Command.asNoop),
              )
            : $.model,
    },
    view: (h) => {
      const { route, owner } = h.props;

      const page = h.div.class("flex flex-1 flex-col");

      if (route._tag === "Library") {
        return page.children(
          h.h1.attrs({ tabindex: "-1", autofocus: "" }).class("sr-only").children("Library"),
          h.children.overview(),
        );
      }

      if (route._tag === "LibraryCompare") {
        return page.children(
          LibraryComparePage(h, { key: `compare:${route.params.item}`, props: { owner, route } }),
        );
      }

      const { project } = route.search;
      const opened = project === undefined ? null : listedIn(project, "library", h.reads.open);

      const listed =
        opened === null
          ? h.props.listed
          : { overview: projectLibrary(opened.route), text: opened.text };

      const openedEntry = loadedValue(h.queries.entry);
      const entry = openedEntry?.entry;
      const folder = entry?.folder;
      const latest = route._tag === "LibraryItem" && !route.search.file;

      const landing = loadedValue(h.queries.landing)?.entry;

      const folderHeader =
        !route.search.standalone &&
        entry &&
        folder &&
        route._tag === "LibraryItem" &&
        LibraryOverview(h, {
          key: entry.id,
          props: {
            owner,
            project: null,
            shown: true,
            preview: Boolean(folder.opensTo) || Boolean(route.search.file),
            ...(route.search.file && { file: route.search.file }),
            download: landing ? downloadOf(landing) : null,
            overview: AppRoute.Library({ search: { directory: entry.id } }),
            text: noText,
          },
          onEmit: (event) => event,
        });

      if (folderHeader && latest && !folder.opensTo) {
        return page.children(folderHeader);
      }

      const file = latest && folder?.opensTo;
      const child = file && openedEntry?.shown?.files.find((f) => f.id === file);

      const preview =
        file && !folder.keepTogether
          ? AppRoute.LibraryItem({ params: { item: file }, search: route.search })
          : child
            ? { ...route, search: { ...route.search, file: child.path } }
            : route;

      const shown = [entry, landing].find((known) => known?.id === preview.params.item);

      return page.children(
        folderHeader,
        LibraryItemPage(h, {
          key: "item",
          props: {
            owner,
            route: preview,
            inFolder: Boolean(folderHeader),
            ...listed,
            ...(entry && preview.params.item === entry.id && { entry }),
            ...(shown?.icon && { icon: shown.icon }),
            ...(shown?.description && { description: shown.description }),
          },
        }),
      );
    },
  })
  .pipe(Component.provide([OpenEntry.layer, MarkOpened.layer]));

export const LibraryPage = Html.component({
  name: "LibraryPage",
  props: Props,
  model: Schema.Null,
  message: Schema.Never,
  reads: { listed: OpenLibraryList },
}).make({
  init: () => null,
  update: () => null,
  view: (h) => OpenPage(h, { props: { ...h.props, listed: h.reads.listed } }),
});
