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
import { isText } from "@fleetfrog/protocol/library/libraryFiles";
import { libraryFileAddress, type LibraryItem } from "@fleetfrog/protocol/library/libraryItem";

import { failureOf } from "../../sessions/sessionFailure.ts";
import { describeMissing } from "../libraryFailure.ts";
import { ReadItem, refreshItem } from "../libraryQueries.ts";
import { shownTextBytes } from "../preview/ReadText.ts";
import { ChangedFile } from "./ChangedFile.ts";
import { compareFiles, type FileChange, type SavedFile } from "./compareFiles.ts";
import { otherFiles } from "./otherFiles.ts";

const CompareRoute = AppRoute.subset(["LibraryCompare"]);

const Side = Schema.Literals(["from", "to"]);
type Side = typeof Side.Type;

const Message = UiSchema.TaggedEnum({
  Loaded: {},
  Chose: { side: Side, version: Schema.Int },
  Retried: {},
});

const openedAtFirst = 5;

const hasLines = ({ mediaType, size, missing }: SavedFile) =>
  isText(mediaType) && !mediaType.startsWith("image/") && size <= shownTextBytes && !missing;

type Changed = Extract<FileChange, { readonly kind: "changed" }>;

const isReadable = (change: FileChange): change is Changed =>
  change.kind === "changed" &&
  change.before.sha256 !== change.after.sha256 &&
  hasLines(change.before) &&
  hasLines(change.after);

function summarise({ changes, unchanged }: ReturnType<typeof compareFiles>) {
  const counted = { changed: 0, added: 0, removed: 0 };

  for (const { kind } of changes) {
    counted[kind] += 1;
  }

  return changes.length === 0
    ? "These versions have the same files."
    : [
        counted.changed > 0 && `${plural(counted.changed, "file")} changed`,
        counted.added > 0 && `${plural(counted.added, "file")} added`,
        counted.removed > 0 && `${plural(counted.removed, "file")} removed`,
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
        version: route.params.from,
      }),
    },
    after: {
      query: ReadItem,
      dropPrevious: true,
      args: ({ props: { owner, route } }) => ({
        owner,
        item: route.params.item,
        version: route.params.to,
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
        const { route } = $.props;

        return $.run(
          Router.replace(AppRoute, {
            ...route,
            params: { ...route.params, [side]: version },
          }).pipe(Command.asNoop),
        );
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
      const { params, search } = h.props.route;
      const { item, from, to } = params;
      const [before, after] = [keepLoaded(h.queries.before), keepLoaded(h.queries.after)];
      const earlier = AsyncResult.isSuccess(before) ? before.value : null;
      const later = AsyncResult.isSuccess(after) ? after.value : null;
      const versions = versionsOf([later, earlier]);
      const failure = failureOf(before, after);
      const compared = earlier && later && compareFiles(earlier.shown.files, later.shown.files);

      const back =
        later?.versions[0].version === to
          ? AppRoute.LibraryItem.href({ params: { item }, search })
          : AppRoute.LibraryVersion.href({ params: { item, version: to }, search });

      const chooser = (side: Side) => {
        const chosen = params[side];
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

        if (compared === null) {
          return loaded ? paneLoadingMark(h) : pageLoadingMark(h);
        }

        const readable = compared.changes.filter(isReadable);
        const others = compared.changes.filter((change) => !isReadable(change));

        return h.div
          .key("changes")
          .class("space-y-4")
          .children(
            others.length > 0 && otherFiles(h, others, { item, from, to, search }),
            readable.map(({ before: old, after: current }, index) =>
              ChangedFile(h, {
                key: `${from}:${to}:${current.path}`,
                props: {
                  path: current.path,
                  earlierPath: old.path,
                  before: { address: libraryFileAddress(item, from, old.path), size: old.size },
                  after: {
                    address: libraryFileAddress(item, to, current.path),
                    size: current.size,
                  },
                  startsOpen: index < openedAtFirst,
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
            h.p
              .key("summary")
              .attr("role", "status")
              .class("min-h-5 text-ink-muted")
              .children(failure === undefined && compared && summarise(compared)),
            content(),
          ),
      );
    },
  })
  .pipe(Component.provide(ReadItem.layer));
