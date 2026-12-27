import { Array as Arr, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ArrowLeft } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { keepLoaded } from "#/rpc/keepLoaded.ts";
import { Button } from "#/ui/Button.ts";
import { dateAndTime } from "#/ui/dateFormats.ts";
import { Icon } from "#/ui/Icon.ts";
import { pageLoadingMark, paneLoadingMark } from "#/ui/Loading.ts";
import { plural } from "#/ui/plural.ts";
import { RefreshNotice } from "#/ui/RefreshNotice.ts";
import { Select } from "#/ui/Select.ts";
import { ViewSwitch } from "#/ui/ViewSwitch.ts";

import { failureOf } from "../../sessions/sessionFailure.ts";
import { describeMissing } from "../libraryFailure.ts";
import { ReadItem, refreshItem } from "../libraryQueries.ts";
import { addressIn, followFiles } from "../preview/fileVersions.ts";
import { previewKind } from "../preview/previewKind.ts";
import { shownTextBytes } from "../preview/ReadText.ts";
import { ChangedFile } from "./ChangedFile.ts";
import { compareFiles, hasLines, type FileChange, type SavedFile } from "./compareFiles.ts";
import { otherFiles } from "./otherFiles.ts";

import type { LibraryItem } from "@fleetfrog/protocol/library/libraryItem";

const CompareRoute = AppRoute.subset(["LibraryCompare"]);
type CompareSearch = (typeof CompareRoute.Type)["search"];

const Side = Schema.Literals(["from", "to"]);
type Side = typeof Side.Type;

const Message = UiSchema.TaggedEnum({
  Loaded: {},
  Chose: { side: Side, version: Schema.Int },
  Retried: {},
});

const canRead = (file: SavedFile) => hasLines(file) && file.size <= shownTextBytes;

type Changed = Extract<FileChange, { readonly kind: "changed" }>;

const isReadable = (change: FileChange): change is Changed =>
  change.kind === "changed" &&
  change.before.sha256 !== change.after.sha256 &&
  canRead(change.before) &&
  canRead(change.after);

const isDocument = ({ before, after }: Changed) =>
  previewKind(before) === "markdown" && previewKind(after) === "markdown";

interface ComparedVersion {
  readonly version: number;
  readonly files: ReadonlyArray<SavedFile>;
}

function addressedSides(item: string, before: ComparedVersion, after: ComparedVersion) {
  const versions = [before.version, after.version];
  const saved = followFiles(new Map(), { ...before, versions });
  const earlier = addressIn(item, before.version, saved);
  const later = addressIn(item, after.version, followFiles(saved, { ...after, versions }));
  const [earlierFiles, laterFiles] = [before.files.map(earlier), after.files.map(later)];

  return (change: Changed) => ({
    before: { file: earlier(change.before), files: earlierFiles },
    after: { file: later(change.after), files: laterFiles },
  });
}

function summarise({ changes, unchanged }: ReturnType<typeof compareFiles>) {
  const counted = { changed: 0, added: 0, removed: 0, unknown: 0 };

  for (const { kind } of changes) {
    counted[kind] += 1;
  }

  return changes.length === 0
    ? "These versions have the same files."
    : [
        counted.changed > 0 && `${plural(counted.changed, "file")} changed`,
        counted.added > 0 && `${plural(counted.added, "file")} added`,
        counted.removed > 0 && `${plural(counted.removed, "file")} removed`,
        counted.unknown > 0 && `${plural(counted.unknown, "file")} unknown`,
        unchanged > 0 && `${plural(unchanged, "file")} unchanged`,
      ]
        .filter(Boolean)
        .join(" · ");
}

const versionsOf = (items: ReadonlyArray<LibraryItem | null>) =>
  Arr.dedupeWith(
    items.flatMap((item) => [
      ...(item?.versions ?? []),
      ...(item?.trashedVersion ? [item.trashedVersion] : []),
    ]),
    (left, right) => left.version === right.version,
  ).toSorted((left, right) => right.version - left.version);

const sideNames = { from: "From", to: "To" } satisfies Record<Side, string>;

export const LibraryComparePage = Html.component({
  name: "LibraryComparePage",
  props: Schema.Struct({ owner: Schema.String, route: CompareRoute }),
  model: Schema.Struct({ loaded: Schema.Boolean }),
  message: Message,
  queries: {
    before: {
      query: ReadItem,
      dropPrevious: true,
      args: ({ props: { owner, route } }) => ({
        owner,
        item: route.params.item,
        version: route.search.from,
      }),
    },
    after: {
      query: ReadItem,
      dropPrevious: true,
      args: ({ props: { owner, route } }) => ({
        owner,
        item: route.params.item,
        version: route.search.to,
      }),
      onChange: (result) => (AsyncResult.isInitial(result) ? undefined : Message.Loaded()),
    },
  },
})
  .make({
    init: () => ({ loaded: false }),
    update: {
      Loaded: ($) => $.evolve({ loaded: true }),
      Chose: ($, { side, version }) => {
        const chosen = side === "from" ? { from: version } : { to: version };

        return $.run(Router.patchSearch(AppRoute, $.props.route, chosen).pipe(Command.asNoop));
      },
      Retried: ($) => $.run(refreshItem.make({})),
    },
    head: ({ queries }) => {
      const after = keepLoaded(queries.after);

      return AsyncResult.isSuccess(after)
        ? [Head.title(`Compare versions · ${after.value.title} · FleetFrog`)]
        : [];
    },
    view: (h, { loaded }) => {
      const { params, search: compared } = h.props.route;
      const { item } = params;
      const { from, to, view, ...search } = compared;
      const [before, after] = [keepLoaded(h.queries.before), keepLoaded(h.queries.after)];
      const earlier = AsyncResult.isSuccess(before) ? before.value : null;
      const later = AsyncResult.isSuccess(after) ? after.value : null;
      const versions = versionsOf([later, earlier]);
      const failure = failureOf(before, after);
      const files = earlier && later && compareFiles(earlier.shown.files, later.shown.files);

      const readable = files ? files.changes.filter(isReadable) : [];

      const back =
        later?.versions[0].version === to
          ? AppRoute.LibraryItem.href({ params: { item }, search })
          : AppRoute.LibraryVersion.href({ params: { item, version: to }, search });

      const shownAs = (chosen: Pick<CompareSearch, "view">) =>
        AppRoute.LibraryCompare.href({ params, search: { from, to, ...search, ...chosen } });

      const chooser = (side: Side) => {
        const chosen = compared[side];
        const other = side === "from" ? to : from;
        const known = versions.some(({ version }) => version === chosen);

        return h.label
          .key(side)
          .class("flex min-w-0 items-center gap-2 max-sm:w-full")
          .children(
            h.span.class("text-ink-muted max-sm:w-10").children(sideNames[side]),
            Select(h, {
              className: "min-w-0 flex-1 sm:w-72",
              element: h.select
                .value(String(chosen))
                .on("change", ({ value }) => Message.Chose({ side, version: Number(value) })),
              children: [
                !known &&
                  h.option
                    .key("chosen")
                    .attr("value", String(chosen))
                    .children(`Version ${chosen}`),
                ...versions.map(({ version, savedAt }) =>
                  h.option
                    .key(String(version))
                    .attr("value", String(version))
                    .disabled(version === other)
                    .children(`Version ${version} · ${dateAndTime.format(new Date(savedAt))}`),
                ),
              ],
            }),
          );
      };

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
                    href: back,
                    "aria-label": "Back to the item",
                    title: "Back to the item",
                  })
                  .class(
                    "-ms-2 grid size-9 shrink-0 place-items-center rounded-md text-ink-muted hover:bg-surface-raised hover:text-ink",
                  )
                  .children(Icon(h, ArrowLeft, "size-4.5 rtl:-scale-x-100")),
                h.div.class("min-w-0").children(
                  h.h1
                    .attrs({ tabindex: "-1", autofocus: "" })
                    .class("text-lg leading-snug font-semibold")
                    .children("Compare versions"),
                  h.p
                    .attr("dir", "auto")
                    .class("text-[0.8125rem] text-ink-muted wrap-anywhere lg:truncate")
                    .children((later ?? earlier)?.title ?? "\u00a0"),
                ),
              ),
              h.div
                .class("flex flex-wrap items-center gap-x-4 gap-y-2 max-sm:w-full")
                .children(chooser("from"), chooser("to")),
            ),
        );

      const content = () => {
        if (failure !== undefined) {
          const gone =
            failure?._tag === "LibraryItemMissing" || failure?._tag === "LibraryVersionMissing";

          return h.div
            .key("failure")
            .class("mx-auto flex max-w-md flex-col items-center gap-4 py-16 text-center")
            .children(
              h.p.attr("role", "alert").children(describeMissing(failure)),
              gone
                ? h.a
                    .attr(
                      "href",
                      failure._tag === "LibraryItemMissing"
                        ? AppRoute.Library.href()
                        : AppRoute.LibraryItem.href({ params: { item }, search }),
                    )
                    .class("font-medium text-accent-text hover:underline")
                    .children(
                      failure._tag === "LibraryItemMissing"
                        ? "Back to the Library"
                        : "Open the latest version",
                    )
                : Button(h, { onPress: Message.Retried() }).children("Try again"),
            );
        }

        if (files === null) {
          return loaded ? paneLoadingMark(h, "Hub") : pageLoadingMark(h, "Hub");
        }

        const others = files.changes.filter((change) => !isReadable(change));

        const sides = addressedSides(
          item,
          { version: from, files: earlier?.shown.files ?? [] },
          { version: to, files: later?.shown.files ?? [] },
        );

        return h.div
          .key("changes")
          .class("space-y-4")
          .children(
            others.length > 0 && otherFiles(h, others, { item, from, to, search }),
            readable.map((change, index) =>
              ChangedFile(h, {
                key: `${from}:${to}:${change.after.path}`,
                props: {
                  ...sides(change),
                  startsOpen: index === 0,
                  isFormatted: view === "formatted" && isDocument(change),
                },
              }),
            ),
          );
      };

      return h.div.children(
        header,
        RefreshNotice(h, {
          subject: "this comparison",
          results: [h.queries.before, h.queries.after],
          onRetry: Message.Retried(),
        }),
        h.div
          .key("body")
          .class("mx-auto w-full max-w-repositories space-y-4 px-4 pt-4 pb-10 text-sm sm:px-8")
          .children(
            h.div
              .key("summary")
              .class("flex min-h-5 flex-wrap items-center justify-between gap-x-4 gap-y-2")
              .children(
                h.p
                  .attr("role", "status")
                  .class("text-ink-muted")
                  .children(failure === undefined && files && summarise(files)),
                failure === undefined &&
                  readable.some(isDocument) &&
                  ViewSwitch(h, {
                    label: "Show documents as",
                    views: [
                      { label: "Text", isShown: view === undefined, href: shownAs({}) },
                      {
                        label: "Formatted",
                        isShown: view === "formatted",
                        href: shownAs({ view: "formatted" }),
                      },
                    ],
                  }),
              ),
            content(),
          ),
      );
    },
  })
  .pipe(Component.provide(ReadItem.layer));
