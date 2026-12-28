import { Effect, Schema } from "effect";
import { Command, Component, Mount, Router, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { ArrowDown, ArrowUp, Search, X } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { loadedValue } from "#/rpc/keepLoaded.ts";
import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { Icon } from "#/ui/Icon.ts";
import { paneLoadingMark } from "#/ui/Loading.ts";

import { linkScroller } from "../../markdown/followLinks.ts";
import { matchesOf } from "../../sessions/highlighted.ts";
import { refreshItem } from "../libraryQueries.ts";
import { MarkdownDocument } from "../preview/markdown/MarkdownDocument.ts";
import { PreviewFile } from "../preview/previewFile.ts";
import { ReadingPosition, restoreReading } from "../preview/readingPosition.ts";
import { Choice, chosenText, Review } from "./draftMerge.ts";
import { DraftPreview } from "./DraftPreview.ts";
import { dropDraft } from "./drafts.ts";
import { Base, Opening, OpenText, SaveOutcome, SaveTyped } from "./editText.ts";
import { keepTyped } from "./keepTyped.ts";
import { reviewChanges, reviewHeading } from "./ReviewChanges.ts";
import { TextPlace } from "./SaveText.ts";
import { showMatch } from "./selectText.ts";

import type { View } from "effect/ui";

const Before = Schema.Union([Schema.Literals(["editing", "closing"]), Router.Attempt]);

const Pane = Schema.Literals(["write", "preview"]);

const Message = UiSchema.TaggedEnum({
  Answered: { opening: Opening },
  RequestedLatest: {},
  Find: {},
  Searched: { phrase: Schema.String },
  Stepped: { backwards: Schema.Boolean },
  ClosedFind: {},
  Typed: { text: Schema.String },
  Kept: { kept: Schema.Boolean },
  Chose: { pane: Pane },
  RequestedSave: { separateFrom: Schema.NullOr(Schema.String) },
  Selected: { index: Schema.Int, choice: Choice },
  ViewedChange: { position: Schema.Int },
  Resumed: {},
  Finished: { outcome: SaveOutcome },
  AskedToDiscard: { before: Before },
  Stayed: {},
  Discarded: {},
  RequestedClose: {},
});

const Events = UiSchema.TaggedEnum({ Saved: { version: Schema.Int }, Closed: {} });

const ForgetTyped = Command.make(
  "Library/forgetTyped",
  { args: { draftKey: Schema.String } },
  ({ draftKey }) =>
    Effect.sync(() => {
      dropDraft(draftKey);

      return Component.noop;
    }),
);

const Latest = Schema.Struct({
  version: Schema.Int,
  sha256: Schema.String,
  size: Schema.Int,
  address: Schema.String,
});

const EditorFiles = Schema.Array(Schema.Struct({ ...PreviewFile.fields, sha256: Schema.String }));

function companionsChanged(
  before: typeof EditorFiles.Type,
  after: typeof EditorFiles.Type,
  path: string,
) {
  if (before.length !== after.length) {
    return true;
  }

  if (before[0]?.version === after[0]?.version) {
    return false;
  }

  const hashes = new Map(before.map((file) => [file.path, file.sha256]));

  return after.some((file) => file.path !== path && hashes.get(file.path) !== file.sha256);
}

const maximumPhraseLength = 4096;
const search = Html.ref("Find text", "input");
const writing = Html.ref("Library text", "textarea");

const open = (
  { place, latest }: { readonly place: TextPlace; readonly latest: typeof Latest.Type | null },
  leaving: string | null,
) =>
  Command.map(
    OpenText.make({
      place,
      latest,
      leaving,
    }),
    (opening) => Message.Answered({ opening }),
  );

const paneClass = "min-h-0 min-w-0 flex-1 bg-surface ";

const paneButton =
  "min-h-10 flex-1 font-medium text-ink-muted hover:text-ink focus-visible:-outline-offset-2 aria-pressed:bg-accent-soft aria-pressed:text-accent-text";

export const TextEditor = Html.component({
  name: "TextEditor",
  props: Schema.Struct({
    place: TextPlace,
    position: ReadingPosition,
    latest: Schema.NullOr(Latest),
    files: EditorFiles,
    drawn: Schema.Boolean,
    locked: Schema.Boolean,
  }),
  model: Schema.Struct({
    base: Schema.NullOr(Base),
    phrase: Schema.NullOr(Schema.String),
    step: Schema.NullOr(Schema.Int),
    files: EditorFiles,
    text: Schema.String,
    problem: Schema.NullOr(Schema.String),
    pane: Pane,
    keeps: Schema.Boolean,
    opening: Schema.Boolean,
    saving: Schema.Boolean,
    review: Schema.NullOr(Review),
    cannotMerge: Schema.NullOr(Schema.String),
    asking: Schema.NullOr(Before),
  }),
  message: Message,
  events: Events,
  queries: {
    preview: {
      query: DraftPreview,
      debounce: "250 millis",
      args: ({ props: { place, drawn }, model: { base, text, files } }) =>
        drawn && base !== null ? { text, path: place.path, files } : undefined,
    },
  },
})
  .make({
    init: ($) =>
      $.set({
        base: null,
        phrase: null,
        step: null,
        files: $.props.files,
        text: "",
        problem: null,
        pane: "write",
        keeps: true,
        opening: true,
        saving: false,
        review: null,
        cannotMerge: null,
        asking: null,
      }).run(open($.props, null)),
    update: {
      Answered: ($, { opening }) =>
        Opening.match(opening, {
          Opened: ({ base, text, kept }) =>
            $.evolve({
              base,
              text,
              step: null,
              keeps: kept,
              problem: null,
              cannotMerge: null,
              opening: false,
            }).run(HtmlCommand.focus(writing, () => Component.noop)),
          Closed: () => $.emit(Events.Closed()),
          Unopened: ({ message }) => $.evolve({ problem: message, opening: false }),
        }),
      RequestedLatest: ($) =>
        $.evolve({ files: $.props.files, problem: null, opening: true }).run(
          open($.props, $.model.base?.draftKey ?? null),
        ),
      Find: ($) =>
        $.evolve({ phrase: $.model.phrase ?? "", pane: "write" }).run(
          HtmlCommand.focus(search, () => Component.noop),
        ),
      Searched: ($, { phrase }) => $.evolve({ phrase, step: null }),
      Stepped: ($, { backwards }) => {
        const { step } = $.model;
        const next = backwards ? (step ?? 0) - 1 : (step ?? -1) + 1;

        return $.evolve({ step: next, pane: "write" }).run(
          HtmlCommand.focus(search, () => Component.noop),
        );
      },
      ClosedFind: ($) =>
        $.evolve({ phrase: null, step: null }).run(
          HtmlCommand.focus(writing, () => Component.noop),
        ),
      Typed: ($, { text }) => $.evolve({ text, step: null, problem: null }),
      Kept: ($, { kept }) => $.evolve({ keeps: kept }),
      Chose: ($, { pane }) => $.evolve({ pane }),
      Selected: ($, { index, choice }) => {
        const { review } = $.model;

        return review
          ? $.evolve({ review: { ...review, choices: review.choices.with(index, choice) } })
          : $.model;
      },
      ViewedChange: ($, { position }) => {
        const { review } = $.model;

        return review
          ? $.evolve({ review: { ...review, position } }).run(
              HtmlCommand.focus(reviewHeading, () => Component.noop),
            )
          : $.model;
      },
      Resumed: ($) =>
        $.evolve({ review: null, pane: "write", problem: null }).run(
          HtmlCommand.focus(writing, () => Component.noop),
        ),
      RequestedSave: ($, { separateFrom }) => {
        const { place, latest, locked } = $.props;
        const { base, text, opening, saving, review } = $.model;

        if (separateFrom !== null && separateFrom !== latest?.sha256) {
          return $.model;
        }

        if (review && (review.sha256 !== latest?.sha256 || chosenText(review) === null)) {
          return $.model;
        }

        return base === null || latest === null || base.text === text || locked || opening || saving
          ? $.model
          : $.evolve({ saving: true, problem: null, cannotMerge: null }).run(
              Command.map(
                SaveTyped.make({
                  place,
                  text,
                  base,
                  known: latest.sha256,
                  separate: separateFrom !== null,
                  review,
                }),
                (outcome) => Message.Finished({ outcome }),
              ),
            );
      },
      Finished: ($, { outcome }) =>
        SaveOutcome.match(outcome, {
          Saved: ({ version }) => $.emit(Events.Saved({ version })),
          Overtaken: () =>
            $.evolve({ saving: false, review: null, pane: "write" }).run(
              refreshItem.make({}),
              HtmlCommand.focus(writing, () => Component.noop),
            ),
          Review: ({ review }) =>
            $.evolve({ saving: false, review, phrase: null }).run(
              HtmlCommand.focus(reviewHeading, () => Component.noop),
            ),
          CannotMerge: ({ sha256 }) => $.evolve({ saving: false, cannotMerge: sha256 }),
          Refused: ({ message }) => $.evolve({ saving: false, problem: message }),
        }),
      AskedToDiscard: ($, { before }) => $.evolve({ asking: before }),
      Stayed: ($) => $.evolve({ asking: null }),
      Discarded: ($) => {
        const { asking, base } = $.model;

        if (asking === null || base === null) {
          return $.model;
        }

        if (asking === "editing") {
          return $.evolve({ files: $.props.files, asking: null, opening: true }).run(
            open($.props, base.draftKey),
          );
        }

        const leaving = $.evolve({ asking: null, keeps: true }).run(
          ForgetTyped.make({ draftKey: base.draftKey }),
        );

        return asking === "closing"
          ? leaving.emit(Events.Closed())
          : leaving.run(Router.Retry.make({ attempt: asking }).pipe(Command.asNoop));
      },
      RequestedClose: ($) =>
        $.model.keeps ? $.emit(Events.Closed()) : $.evolve({ asking: "closing" }),
    },
    subscriptions: ({ model: { keeps } }) => [
      !keeps && Router.blocked("editor", (attempt) => Message.AskedToDiscard({ before: attempt })),
    ],
    view: (
      h,
      {
        base,
        files,
        text,
        problem,
        pane,
        opening,
        saving,
        asking,
        phrase,
        step,
        review,
        cannotMerge,
      },
    ) => {
      const { place, latest, drawn, locked } = h.props;
      const busy = opening || saving;
      const matches = phrase && phrase.length <= maximumPhraseLength ? matchesOf(text, phrase) : [];
      const count = matches.length;
      const match = step === null || count === 0 ? -1 : ((step % count) + count) % count;

      const amount = count === 0 ? "No matches" : `${count} ${count === 1 ? "match" : "matches"}`;

      const shortcut = ({ key, ctrl, meta, shift, composing }: Html.KeyPayload) => {
        if (composing || asking !== null) {
          return undefined;
        }

        if (phrase !== null && key === "Escape") {
          return Message.ClosedFind();
        }

        if (ctrl || meta) {
          if (key.toLowerCase() === "s") {
            return Message.RequestedSave({ separateFrom: null });
          }

          if (!review && key.toLowerCase() === "f") {
            return Message.Find();
          }

          if (phrase !== null && key.toLowerCase() === "g") {
            return Message.Stepped({ backwards: shift });
          }
        }

        return undefined;
      };

      const control = (
        label: string,
        icon: typeof X,
        message: typeof Message.Type,
        disabled = false,
      ) =>
        h.button
          .attrs({
            type: "button",
            "aria-label": label,
            title: label,
            disabled: disabled ? "" : undefined,
          })
          .on("click", message)
          .class(
            "grid size-8 shrink-0 place-items-center rounded-md text-ink-muted hover:bg-surface-raised hover:text-ink disabled:opacity-50 pointer-coarse:size-10",
          )
          .children(Icon(h, icon));

      const { item, path } = place;
      const changed = base !== null && base.text !== text;
      const overtaken = base !== null && latest !== null && latest.sha256 !== base.sha256;

      const otherChanges =
        !busy && latest !== null && companionsChanged(files, h.props.files, path);

      const preview = loadedValue(h.queries.preview);
      const both = drawn ? "max-md:data-hidden:hidden " : "";

      const notice = (key: string, ...content: View.Children<typeof Message.Type, never>) =>
        h.div
          .key(key)
          .attr("role", "status")
          .class(
            "flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-line bg-canvas px-4 py-2.5",
          )
          .children(content);

      return h.section
        .attr("aria-label", "Editor")
        .class(
          "flex h-[75dvh] min-h-80 min-w-0 flex-col overflow-hidden rounded-xl border border-line bg-surface text-[0.8125rem] text-ink lg:col-span-2 lg:h-[calc(100dvh-var(--app-header-height)-8.75rem)]",
        )
        .on("keydown", shortcut, { preventDefault: true })
        .children(
          !review &&
            h.div
              .key("bar")
              .class(
                "flex min-h-11 shrink-0 flex-wrap items-center gap-2 border-b border-line p-1.5",
              )
              .children(
                control("Close editor", X, Message.RequestedClose()),
                h.p
                  .attrs({ dir: "ltr", title: path })
                  .class("min-w-16 flex-1 truncate text-ink-muted")
                  .children(path),
                control("Find", Search, Message.Find()),
                changed &&
                  !busy &&
                  Button(h, {
                    tone: "quiet",
                    size: "compact",
                    onPress: Message.AskedToDiscard({ before: "editing" }),
                  }).children("Discard changes"),
                Button(h, {
                  tone: "primary",
                  size: "compact",
                  disabled: !changed || busy || locked || latest === null,
                  focusableWhenDisabled: true,
                  onPress: Message.RequestedSave({ separateFrom: null }),
                }).children(saving ? "Saving…" : "Save"),
              ),
          phrase !== null &&
            h.div
              .key("find")
              .attr("role", "search")
              .class("flex shrink-0 items-center gap-1 border-b border-line p-1.5")
              .children(
                h.input
                  .ref(search)
                  .attrs({
                    type: "text",
                    "aria-label": "Find in file",
                    placeholder: "Find in file",
                    autocomplete: "off",
                  })
                  .class(
                    "min-h-8 min-w-0 flex-1 rounded-md border border-line bg-canvas px-2 text-base sm:text-sm",
                  )
                  .value(phrase)
                  .on("input", ({ value }) => Message.Searched({ phrase: value }))
                  .on(
                    "keydown",
                    (event) =>
                      event.key === "Enter" && !event.composing
                        ? Message.Stepped({ backwards: event.shift })
                        : shortcut(event),
                    { preventDefault: true },
                  ),
                h.span
                  .attr("role", "status")
                  .class("px-1 text-ink-muted tabular-nums")
                  .children(phrase && (match >= 0 ? `${match + 1} of ${count}` : amount)),
                control("Previous match", ArrowUp, Message.Stepped({ backwards: true }), !count),
                control("Next match", ArrowDown, Message.Stepped({ backwards: false }), !count),
                control("Close find", X, Message.ClosedFind()),
              ),
          problem !== null &&
            h.div
              .key("problem")
              .attr("role", "alert")
              .class(
                "flex shrink-0 flex-wrap items-center gap-3 border-b border-line px-4 py-2.5 text-danger",
              )
              .children(
                problem,
                base === null &&
                  Button(h, { size: "compact", onPress: Message.RequestedLatest() }).children(
                    "Try again",
                  ),
              ),
          locked && notice("locked", "Restore this item to save your changes."),
          latest === null &&
            notice(
              "gone",
              "The newest version doesn’t have this file any more. Copy your text to keep it.",
            ),
          !review &&
            otherChanges &&
            !overtaken &&
            notice(
              "companions",
              `Other files changed in version ${latest.version}. Saving keeps those changes.`,
            ),
          changed &&
            latest &&
            cannotMerge === latest.sha256 &&
            notice(
              "separate",
              `Couldn’t combine your draft with version ${latest.version}. You can save the draft on its own. Version ${latest.version} stays in the history.`,
              Button(h, {
                size: "compact",
                disabled: locked || busy,
                onPress: Message.RequestedSave({ separateFrom: latest.sha256 }),
              }).children("Save draft separately"),
            ),
          !review &&
            overtaken &&
            (!changed || cannotMerge !== latest.sha256) &&
            !busy &&
            notice(
              "overtaken",
              `Version ${latest.version} was saved while you were editing.` +
                (changed
                  ? base.text === null
                    ? " Saving adds yours as the newest version."
                    : " Saving combines separate edits. You choose between changes to the same lines."
                  : "") +
                (otherChanges ? " Other files also changed." : ""),
              changed
                ? h.a
                    .attrs({
                      href: AppRoute.LibraryVersion.href({
                        params: { item, version: latest.version },
                        search: { file: path },
                      }),
                      target: "_blank",
                      rel: "noopener",
                    })
                    .class("font-medium text-accent-text hover:underline")
                    .children(`Open version ${latest.version} in a new tab`)
                : Button(h, { size: "compact", onPress: Message.RequestedLatest() }).children(
                    `Edit version ${latest.version}`,
                  ),
            ),
          review &&
            latest &&
            review.sha256 !== latest.sha256 &&
            notice(
              "stale",
              `Version ${latest.version} was saved. Go back to your draft and save again to compare it.`,
            ),
          review &&
            reviewChanges(h, review, {
              saving,
              locked,
              stale: review.sha256 !== latest?.sha256,
              onChoose: (index, choice) => Message.Selected({ index, choice }),
              onMove: (position) => Message.ViewedChange({ position }),
              back: Message.Resumed(),
              save: Message.RequestedSave({ separateFrom: null }),
            }),
          !review &&
            drawn &&
            h.div
              .key("panes")
              .attrs({ role: "group", "aria-label": "Show" })
              .class("flex shrink-0 border-b border-line md:hidden")
              .children(
                (["write", "preview"] as const).map((choice) =>
                  h.button
                    .key(choice)
                    .attrs({ type: "button", "aria-pressed": pane === choice ? "true" : "false" })
                    .on("click", Message.Chose({ pane: choice }))
                    .class(paneButton)
                    .children(choice === "write" ? "Write" : "Preview"),
                ),
              ),
          h.div
            .key("text")
            .onMount(showMatch({ step, match: pane === "write" ? (matches[match] ?? null) : null }))
            .class(review ? "hidden" : "flex min-h-0 flex-1")
            .children(
              base === null
                ? problem === null && paneLoadingMark(h, "Hub", "size-full")
                : [
                    h.textarea
                      .key(base.draftKey)
                      .ref(writing)
                      .attrs({
                        "aria-label": `Text of ${path}`,
                        autocomplete: "off",
                        dir: "auto",
                        readonly: busy ? "" : undefined,
                        "data-hidden": pane === "write" ? undefined : "",
                      })
                      .value(text)
                      .on("input", ({ value }) => Message.Typed({ text: value }))
                      .onMount(
                        keepTyped({ base, position: h.props.position }).pipe(
                          Mount.map(({ kept }) => Message.Kept({ kept })),
                        ),
                      )
                      .class(
                        paneClass +
                          both +
                          "resize-none overflow-auto overscroll-contain p-4 font-mono text-[0.8125rem] leading-relaxed focus-visible:-outline-offset-2 pointer-coarse:text-base sm:p-5",
                      ),
                    drawn &&
                      h.div
                        .key("preview")
                        .onMount(restoreReading({ progress: h.props.position.progress }))
                        .attrs({
                          tabindex: "0",
                          role: "region",
                          "aria-label": "Preview",
                          "data-hidden": pane === "preview" ? undefined : "",
                          [linkScroller]: "",
                        })
                        .class(
                          paneClass +
                            both +
                            "overflow-auto overscroll-contain border-line px-5 py-4 text-[0.9375rem] leading-relaxed focus-visible:-outline-offset-2 md:border-s",
                        )
                        .children(
                          preview !== null &&
                            MarkdownDocument(h, {
                              props: {
                                saved: preview,
                                path,
                                place: "dashboard",
                                ticks: null,
                                isDraft: true,
                              },
                            }),
                        ),
                  ],
            ),
          Dialog(h, {
            key: "discard",
            title: "Discard changes",
            open: asking !== null,
            onClose: Message.Stayed(),
            content: [
              h.div
                .class("space-y-4 text-sm")
                .children(
                  h.p.children(
                    "What you typed is deleted from this browser. You can’t bring it back.",
                  ),
                  h.div
                    .class("flex flex-wrap justify-end gap-2")
                    .children(
                      Button(h, { tone: "quiet", onPress: Message.Stayed() }).children(
                        "Keep editing",
                      ),
                      Button(h, { tone: "danger", onPress: Message.Discarded() }).children(
                        "Discard changes",
                      ),
                    ),
                ),
            ],
          }),
        );
    },
  })
  .pipe(Component.provide([DraftPreview.layer, OpenText.layer, SaveTyped.layer]));
