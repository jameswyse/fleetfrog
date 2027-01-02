import { Array as Arr, Effect, Schema, Stream } from "effect";
import { Command, Component, Mount, Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { CloudOff, FileX, Maximize, Minimize, Pencil } from "lucide";

import { loadedValue } from "#/rpc/keepLoaded.ts";
import { Button } from "#/ui/Button.ts";
import { Icon } from "#/ui/Icon.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { UploadedImage } from "@fleetfrog/protocol/domain/uploadedImage";
import { LibraryKind } from "@fleetfrog/protocol/library/libraryFiles";
import { LibraryItem } from "@fleetfrog/protocol/library/libraryItem";

import { DocumentHeading } from "../../markdown/documentHeadings.ts";
import { Tick } from "../../markdown/tasks.ts";
import { KeptDraft } from "../editing/KeptDraft.ts";
import { isEditable, isText } from "../editing/readWholeText.ts";
import { CurrentTicks, RetryTicks, TickTask, NoteShownVersion } from "../editing/TaskTicks.ts";
import { refreshItem } from "../libraryQueries.ts";
import { pictureFit, pictureFrame } from "../pictureFit.ts";
import { addressIn, FileVersions, followFiles } from "./fileVersions.ts";
import { FileView } from "./FileView.ts";
import { fillScreen, previewFrame } from "./fillScreen.ts";
import { needsOutline, OutlineMenu } from "./markdown/OutlineMenu.ts";
import { otherFirstRow, otherView } from "./otherView.ts";
import { ScriptsOffer } from "./page/ScriptsOffer.ts";
import { previewKind } from "./previewKind.ts";
import { previewNotice } from "./previewNotice.ts";
import { restoreReading } from "./readingPosition.ts";
import { showChange } from "./showChange.ts";

import type { DateTime } from "effect";
import type { View } from "effect/ui";

import type { PreviewFile } from "./previewFile.ts";

const Message = UiSchema.TaggedEnum({
  Pictured: { image: UploadedImage },
  ChoseFile: { path: Schema.String },
  Retried: {},
  ShowedSource: { path: Schema.String },
  ShowedPage: {},
  ChangedFirstRow: { dataIn: Schema.NullOr(Schema.String) },
  ChangedScreen: { filled: Schema.Boolean },
  ReadHeadings: { path: Schema.String, headings: Schema.Array(DocumentHeading) },
  Shown: { path: Schema.String, version: Schema.Int, freshly: Schema.Boolean },
  FollowedFiles: { newer: Schema.Boolean, sameFile: Schema.Boolean },
  Changed: { path: Schema.String, marked: Schema.Boolean },
  Ticked: { path: Schema.String, tick: Tick },
  RetriedTicks: { path: Schema.String },
  Edited: { path: Schema.String },
  Announced: {},
  ToggledOutline: { open: Schema.Boolean },
});
type Message = typeof Message.Type;

const Events = UiSchema.TaggedEnum({
  ChoseFile: { path: Schema.String },
  Pictured: { image: UploadedImage },
  Edited: { path: Schema.String },
});

const frameClass = "flex size-full flex-col overflow-hidden border-line bg-surface text-ink ";

export const barButton =
  "grid size-8 shrink-0 place-items-center rounded-md text-ink-muted hover:bg-surface-raised hover:text-ink pointer-coarse:size-10";

const insetClass = "rounded-xl border";

const tallSpace = "h-[60dvh] min-h-80 min-w-0 lg:h-[calc(100dvh-var(--app-header-height)-8.75rem)]";
const playerSpace = "h-60 min-w-0";

function previewSpace<M, R>(h: Html.H<M>, preview: View.Content<M, R>, spaceClass = tallSpace) {
  return h.div.class(spaceClass).children(preview);
}

export function loadingFrame<M>(h: Html.H<M>, mark: View.Content<M>) {
  return previewSpace(h, h.div.class(frameClass + insetClass).children(mark));
}

function imageStrip(h: Html.H<Message>, images: ReadonlyArray<PreviewFile>, shown: string) {
  return h.ul
    .key("images")
    .attr("aria-label", "Images")
    .class(
      "flex shrink-0 gap-2 overflow-x-auto overscroll-x-contain border-t border-line bg-surface p-2.5",
    )
    .children(
      images.map(({ path, address, mediaType, missing }) =>
        h.li.key(path).children(
          h.button
            .attrs({
              type: "button",
              "aria-label": `Show ${path}`,
              "aria-current": path === shown ? "true" : undefined,
              title: path,
            })
            .on("click", Message.ChoseFile({ path }))
            .class(
              pictureFrame +
                " h-14 w-20 p-1 rounded-md border border-line bg-canvas text-ink-muted hover:border-ink-muted aria-[current=true]:border-accent aria-[current=true]:outline-1 aria-[current=true]:outline-accent",
            )
            .children(
              missing
                ? Icon(h, FileX, "size-5")
                : h.img
                    .attrs({
                      src: address,
                      alt: "",
                      loading: "lazy",
                      decoding: "async",
                    })
                    .class(pictureFit({ mediaType })),
            ),
        ),
      ),
    );
}

function updateLabel(
  h: Html.H<Message>,
  {
    savedBy,
    savedAt,
    leads,
  }: {
    readonly savedBy: string;
    readonly savedAt: DateTime.Utc | null;
    readonly leads: boolean;
  },
) {
  const words = [
    `Updated by ${savedBy} `,
    savedAt !== null && RelativeTime(h, { key: "updated", props: { at: savedAt } }),
  ];

  return leads
    ? h.button
        .key("updated")
        .attrs({ type: "button", title: "Show the change" })
        .onMount(showChange())
        .class(
          "relative min-w-0 truncate rounded-sm font-medium text-accent-text after:absolute after:-inset-y-2 after:inset-x-0 hover:underline",
        )
        .children(words)
    : h.p.key("updated").class("min-w-0 truncate").children(words);
}

const Props = Schema.Struct({
  owner: Schema.String,
  progress: Schema.Finite,
  editable: Schema.Boolean,
  standaloneFrom: Schema.optionalKey(Schema.String),
  item: Schema.String,
  title: Schema.String,
  kind: LibraryKind,
  icon: Schema.optionalKey(Schema.String),
  version: Schema.Int,
  lastVersion: Schema.Int,
  versions: Schema.Array(Schema.Int),
  savedBy: Schema.String,
  savedAt: Schema.NullOr(Schema.DateTimeUtc),
  path: Schema.String,
  files: LibraryItem.fields.shown.fields.files,
  available: Schema.Boolean,
  wantsPicture: Schema.Boolean,
});
type Props = typeof Props.Type;

const placeWhere = (allows: typeof isText, { owner, item, editable, files, path }: Props) => {
  const file = files.find((other) => other.path === path);

  return editable && file && allows(file)
    ? { owner, item, path, sha256: file.sha256, ...(file.id && { fileId: file.id }) }
    : undefined;
};

export const FilePreview = Html.component({
  name: "FilePreview",
  props: Props,
  model: Schema.Struct({
    filled: Schema.Boolean,
    sourceOf: Schema.NullOr(Schema.String),
    firstRowIsDataIn: Schema.NullOr(Schema.String),
    outline: Schema.Struct({
      path: Schema.NullOr(Schema.String),
      headings: Schema.Array(DocumentHeading),
      open: Schema.Boolean,
    }),
    followed: FileVersions,
    updated: Schema.Boolean,
    announced: Schema.String,
    changedIn: Schema.NullOr(Schema.String),
  }),
  message: Message,
  events: Events,
  slots: ["status", "actions"],
  queries: {
    ticks: { query: CurrentTicks, args: ({ props }) => placeWhere(isEditable, props) },
    draft: { query: KeptDraft, args: ({ props }) => placeWhere(isText, props) },
  },
})
  .make({
    init: ($) => ({
      filled: false,
      sourceOf: null,
      firstRowIsDataIn: null,
      outline: { path: null, headings: [], open: false },
      followed: followFiles(new Map(), $.props),
      updated: false,
      announced: "",
      changedIn: null,
    }),
    onPropsChange: (props, previous) =>
      props.files === previous.files &&
      props.versions === previous.versions &&
      props.path === previous.path
        ? undefined
        : Message.FollowedFiles({
            newer: props.version > previous.version,
            sameFile: props.path === previous.path,
          }),
    update: {
      ChoseFile: ($, { path }) => $.emit(Events.ChoseFile({ path })),
      Pictured: ($, { image }) => $.emit(Events.Pictured({ image })),
      Retried: ($) => $.run(refreshItem.make({})),
      ShowedSource: ($, { path }) => $.evolve({ sourceOf: path }),
      ShowedPage: ($) => $.evolve({ sourceOf: null, changedIn: null }),
      ChangedFirstRow: ($, { dataIn }) => $.evolve({ firstRowIsDataIn: dataIn }),
      ChangedScreen: ($, { filled }) => $.evolve({ filled }),
      ReadHeadings: ($, { path, headings }) =>
        $.evolve({
          outline: { path, headings, open: $.model.outline.open && path === $.model.outline.path },
        }),
      Shown: ($, { path, version, freshly }) => {
        const { owner, item } = $.props;

        return $.run(
          NoteShownVersion.make({ place: { owner, item, path }, shown: { version, freshly } }).pipe(
            Command.asNoop,
          ),
        );
      },
      ToggledOutline: ($, { open }) => $.evolve({ outline: { ...$.model.outline, open } }),
      FollowedFiles: ($, { newer, sameFile }) => {
        const followed = followFiles($.model.followed, $.props);
        const { savedBy, version } = $.props;
        const ticks = loadedValue($.queries.ticks);

        const ticked =
          savedBy === "you" &&
          ticks !== null &&
          (ticks.status === "saving" || ticks.saved.some((saved) => saved.version === version));

        return newer && !ticked
          ? $.evolve({
              followed,
              updated: true,
              announced: `Updated to version ${version} by ${savedBy}`,
              changedIn: null,
            })
          : $.evolve({
              followed,
              updated: !ticked && $.model.updated,
              changedIn: sameFile ? $.model.changedIn : null,
            });
      },
      Changed: ($, { path, marked }) => $.evolve({ changedIn: marked ? path : null }),
      Ticked: ($, { path, tick }) => {
        const { owner, item } = $.props;

        return $.evolve({ updated: false }).run(
          TickTask.make({ place: { owner, item, path }, tick }).pipe(Command.asNoop),
        );
      },
      RetriedTicks: ($, { path }) => {
        const { owner, item } = $.props;

        return $.run(RetryTicks.make({ place: { owner, item, path } }).pipe(Command.asNoop));
      },
      Edited: ($, edited) => $.emit(edited),
      Announced: ($) => $.evolve({ announced: "" }),
    },
    subscriptions: ({ model, props }) => [
      model.announced !== "" &&
        Subscription.make("announcement", props.version, () =>
          Stream.fromEffect(Effect.succeed(Message.Announced()).pipe(Effect.delay("10 seconds"))),
        ),
    ],
    view: (h, model) => {
      const {
        filled,
        sourceOf,
        firstRowIsDataIn,
        outline,
        followed,
        updated,
        announced,
        changedIn,
      } = model;

      const {
        item,
        title,
        kind,
        icon,
        version,
        savedBy,
        savedAt,
        path,
        available,
        wantsPicture,
        standaloneFrom,
      } = h.props;

      const standalone = standaloneFrom !== undefined;

      const files = Arr.map(h.props.files, addressIn(item, version, followed));
      const file = files.find((other) => other.path === path) ?? files[0];
      const images = files.filter((other) => previewKind(other) === "image");
      const showsSource = sourceOf === file.path;
      const isPage = available && !file.missing && previewKind(file) === "page";

      const isPlayer =
        available && files.length === 1 && !file.missing && previewKind(file) === "audio";

      const other = available ? otherView(file, { showsText: showsSource }) : null;
      const firstRowIsData = firstRowIsDataIn === file.path;

      const otherRow = available
        ? otherFirstRow(file, { showsText: showsSource, firstRowIsData, place: "dashboard" })
        : null;

      const position = images.findIndex((image) => image.path === file.path);

      const shownProps = { ...h.props, path: file.path };
      const canEdit = placeWhere(isEditable, shownProps) !== undefined;
      const ticks = canEdit ? loadedValue(h.queries.ticks) : null;
      const ticksSaved = ticks?.status === "saved";

      const savedTicks =
        ticks?.saved.filter(
          (saved) =>
            saved.version > h.props.lastVersion || h.props.versions.includes(saved.version),
        ) ?? [];

      const awaitsTicks =
        ticks?.status === "saving" || savedTicks.some((saved) => saved.version > h.props.version);

      const hasDraft =
        placeWhere(isText, shownProps) !== undefined && loadedValue(h.queries.draft) === true;

      const hasOutline =
        available && outline.path === file.path && needsOutline(outline.headings, file.size);

      const frame = h.section
        .attrs({ "aria-label": "Preview", [previewFrame]: "" })
        .onMount(restoreReading({ progress: h.props.progress }))
        .class(frameClass + (filled || standalone ? "" : insetClass))
        .children(
          !standalone &&
            h.div
              .key("bar")
              .class(
                "flex min-h-11 shrink-0 items-center gap-3 border-b border-line ps-4 pe-1.5 max-xs:flex-wrap max-xs:gap-x-2 max-xs:gap-y-0",
              )
              .children(
                h.div
                  .class(
                    "flex min-w-0 flex-1 items-center gap-3 text-[0.8125rem] text-ink-muted max-xs:basis-full max-xs:flex-wrap max-xs:gap-y-0",
                  )
                  .children(
                    h.p
                      .attrs({ dir: "ltr", title: file.path })
                      .class("min-w-8 truncate")
                      .children(file.path),
                    h.slots.status,
                    updated
                      ? updateLabel(h, { savedBy, savedAt, leads: changedIn === file.path })
                      : (ticks?.status === "saving" || ticksSaved) &&
                          h.p
                            .key("ticks")
                            .class("shrink-0")
                            .children(ticksSaved ? "Saved" : "Saving…"),
                    h.p
                      .key("announced")
                      .attr("role", "status")
                      .class("sr-only")
                      .children(announced || (ticksSaved && !updated && "Saved")),
                  ),
                images.length > 1 &&
                  position !== -1 &&
                  h.p
                    .class("shrink-0 text-[0.8125rem] text-ink-muted tabular-nums")
                    .children(`${position + 1} of ${images.length}`),
                (canEdit || hasDraft) &&
                  Button(h, {
                    size: "compact",
                    tone: "quiet",
                    disabled: awaitsTicks,
                    focusableWhenDisabled: true,
                    onPress: Message.Edited({ path: file.path }),
                  }).children(Icon(h, Pencil), hasDraft ? "Continue editing" : "Edit"),
                hasOutline &&
                  OutlineMenu(h, {
                    headings: outline.headings,
                    open: outline.open,
                    onOpenChange: (open) => Message.ToggledOutline({ open }),
                    triggerClass: barButton,
                  }),
                h.slots.actions,
                otherRow !== null &&
                  h.button
                    .key("first-row")
                    .attrs({ type: "button", "aria-label": otherRow.label, title: otherRow.label })
                    .on(
                      "click",
                      Message.ChangedFirstRow({ dataIn: firstRowIsData ? null : file.path }),
                    )
                    .class(barButton)
                    .children(Icon(h, otherRow.icon)),
                other !== null &&
                  h.button
                    .key("source")
                    .attrs({ type: "button", "aria-label": other.label, title: other.label })
                    .on(
                      "click",
                      showsSource
                        ? Message.ShowedPage()
                        : Message.ShowedSource({ path: file.path }),
                    )
                    .class(barButton)
                    .children(Icon(h, other.icon)),
                h.button
                  .key("screen")
                  .attrs({
                    type: "button",
                    "aria-label": filled ? "Leave full screen" : "Fill the screen",
                    title: filled ? "Leave full screen" : "Fill the screen",
                  })
                  .class(barButton)
                  .onMount(
                    fillScreen().pipe(
                      Mount.map((fills) => Message.ChangedScreen({ filled: fills })),
                    ),
                  )
                  .children(Icon(h, filled ? Minimize : Maximize)),
              ),
          ticks !== null &&
            ticks.problem !== null &&
            h.div
              .key("ticks-problem")
              .attr("role", "alert")
              .class(
                "flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-4 py-2.5 text-[0.8125rem] text-danger",
              )
              .children(
                ticks.problem,
                ticks.waiting.length > 0 &&
                  Button(h, {
                    size: "compact",
                    onPress: Message.RetriedTicks({ path: file.path }),
                  }).children("Try again"),
              ),
          available
            ? FileView(h, {
                props: {
                  title,
                  kind,
                  ...(icon && { icon }),
                  file,
                  showsSource,
                  firstRowIsData,
                  files,
                  place: "dashboard",
                  ...(standaloneFrom && { standaloneFrom }),
                  pageScrolls: false,
                  wantsPicture,
                  ticks: ticks && { waiting: ticks.waiting, saved: savedTicks },
                },
                onEmit: {
                  ChoseFile: ({ path: chosen }) => Message.ChoseFile({ path: chosen }),
                  Pictured: ({ image }) => Message.Pictured({ image }),
                  Failed: () => undefined,
                  Retried: () => Message.Retried(),
                  Measured: () => undefined,
                  ReadHeadings: (read) => Message.ReadHeadings(read),
                  Shown: (shown) => Message.Shown(shown),
                  Ticked: ({ path: ticked, tick }) => Message.Ticked({ path: ticked, tick }),
                  Changed: ({ path: changed, marked }) =>
                    Message.Changed({ path: changed, marked }),
                },
              })
            : h.div
                .key("unavailable")
                .class("min-h-0 flex-1 overflow-auto overscroll-contain bg-canvas")
                .children(
                  previewNotice(
                    h,
                    CloudOff,
                    "Preview unavailable",
                    standalone
                      ? "The Library’s files are unavailable."
                      : "The Library’s files are unavailable. The item’s details are still here.",
                  ),
                ),
          isPage &&
            !showsSource &&
            ScriptsOffer(h, { key: "scripts", props: { source: file.address } }),
          available && position !== -1 && images.length > 1 && imageStrip(h, images, file.path),
        );

      if (standalone) {
        return h.div.class("h-dvh min-w-0").children(frame);
      }

      return previewSpace(h, frame, isPlayer ? playerSpace : tallSpace);
    },
  })
  .pipe(
    Component.provide([
      CurrentTicks.layer,
      KeptDraft.layer,
      RetryTicks.layer,
      TickTask.layer,
      NoteShownVersion.layer,
    ]),
  );
