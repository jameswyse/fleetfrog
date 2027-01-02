import { Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { loadedValue } from "#/rpc/keepLoaded.ts";
import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { formatBytes } from "#/ui/formatBytes.ts";
import { paneLoadingMark } from "#/ui/Loading.ts";
import { warnBeforeUnload } from "#/ui/warnBeforeUnload.ts";
import { ItemName, SkillFile, SkillFilePath } from "@fleetfrog/protocol/skills/skillSet";

import { DraftPreview } from "../library/editing/DraftPreview.ts";
import { readForm, writeForm } from "../library/editing/textForm.ts";
import { MarkdownDocument } from "../library/preview/markdown/MarkdownDocument.ts";
import { previewFailure } from "../library/preview/previewNotice.ts";
import { EditOutcome, EditSkill, SkillEdit } from "./changeSkills.ts";
import {
  isMarkdown,
  largestShownFile,
  ReadSkillFile,
  refreshSkillFiles,
  ShownContents,
} from "./readSkillFile.ts";
import { showInvisibleInPath } from "./showInvisible.ts";

const Pane = Schema.Literals(["write", "preview"]);
const Leaving = Schema.Union([Schema.Literals(["closing", "latest"]), Router.Attempt]);

const Message = UiSchema.TaggedEnum({
  Read: { contents: ShownContents },
  Retried: {},
  Typed: { text: Schema.String },
  Chose: { pane: Pane },
  RequestedSave: { replacing: Schema.Boolean },
  Finished: { outcome: EditOutcome },
  KeptSkill: {},
  Kept: { outcome: EditOutcome },
  AskedToLeave: { leaving: Leaving },
  Stayed: {},
  Discarded: {},
  CouldLeave: {},
});

const Events = UiSchema.TaggedEnum({ Closed: {} });

class NavigationUnblocked extends Command.Service<NavigationUnblocked>()(
  "SkillEditor/navigationUnblocked",
  { args: {} },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      Router.Router,
      (router) => () => Effect.yieldNow.pipe(Effect.repeat({ while: () => router.blocked() })),
    ),
  );
}

const Form = Schema.Struct({ marked: Schema.Boolean, newline: Schema.String });

const paneButton =
  "min-h-10 flex-1 font-medium text-ink-muted hover:text-ink focus-visible:-outline-offset-2 aria-pressed:bg-accent-soft aria-pressed:text-accent-text";

const pane = "min-h-0 min-w-0 flex-1 max-md:data-hidden:hidden ";

const textIn = (contents: ShownContents) =>
  contents._tag === "Text"
    ? contents.text
    : contents._tag === "Document"
      ? contents.document.text
      : null;

const latestOf = (file: SkillFile | null) => ({
  base: file,
  saved: file && file.size > 0 ? null : "",
  text: "",
  leaving: null,
  unreadable: false,
  overtaken: false,
  problem: null,
});

export const SkillEditor = Html.component({
  name: "SkillEditor",
  props: Schema.Struct({
    owner: Schema.String,
    name: ItemName,
    path: SkillFilePath,
    file: Schema.NullOr(SkillFile),
    removed: Schema.Boolean,
  }),
  model: Schema.Struct({
    base: Schema.NullOr(SkillFile),
    saved: Schema.NullOr(Schema.String),
    form: Form,
    text: Schema.String,
    pane: Pane,
    unreadable: Schema.Boolean,
    overtaken: Schema.Boolean,
    saving: Schema.Boolean,
    problem: Schema.NullOr(Schema.String),
    leaving: Schema.NullOr(Leaving),
    left: Schema.Boolean,
  }),
  message: Message,
  events: Events,
  queries: {
    contents: {
      query: ReadSkillFile,
      args: ({ props: { owner }, model: { base, saved } }) =>
        base && saved === null ? { owner, file: base } : undefined,
      onChange: (result) =>
        AsyncResult.isSuccess(result) && !result.waiting
          ? Message.Read({ contents: result.value })
          : undefined,
    },
    preview: {
      query: DraftPreview,
      debounce: "250 millis",
      args: ({ props: { path }, model: { text, saved } }) =>
        isMarkdown(path) && saved !== null ? { text, path, files: [] } : undefined,
    },
  },
})
  .make({
    init: ({ props: { file } }) => ({
      base: file,
      saved: file && file.size > 0 ? null : "",
      form: { marked: false, newline: "\n" },
      text: "",
      pane: "write",
      unreadable: false,
      overtaken: false,
      saving: false,
      problem: null,
      leaving: null,
      left: false,
    }),
    update: {
      Read: ($, { contents }) => {
        if ($.model.saved !== null) {
          return $.model;
        }

        const source = textIn(contents);

        if (source === null) {
          return $.evolve({ unreadable: true });
        }

        const { text, form } = readForm(source);

        return $.evolve({ saved: text, text, form });
      },
      Retried: ($) => $.run(refreshSkillFiles.make({})),
      Typed: ($, { text }) => $.evolve({ text, problem: null }),
      Chose: ($, { pane: chosen }) => $.evolve({ pane: chosen }),
      RequestedSave: ($, { replacing }) => {
        const { owner, name, path, file } = $.props;
        const { saved, text, form, saving } = $.model;
        const base = replacing ? file : $.model.base;
        const contents = new TextEncoder().encode(writeForm(text, form));

        if (saved === null || saving || (base !== null && saved === text && !replacing)) {
          return $.model;
        }

        return contents.length > largestShownFile
          ? $.evolve({
              problem: `This is over ${formatBytes(largestShownFile)}, the most a file edited here can hold. Shorten it, then save.`,
            })
          : $.evolve({ base, saving: true, problem: null, overtaken: false }).run(
              Command.map(
                EditSkill.make({
                  owner,
                  name,
                  edit: SkillEdit.Write({
                    path,
                    contents,
                    base: base?.checksum ?? null,
                  }),
                }),
                (outcome) => Message.Finished({ outcome }),
              ).pipe(Command.afterRefetch("5 seconds")),
            );
      },
      Finished: ($, { outcome }) =>
        EditOutcome.match(outcome, {
          Saved: () =>
            $.evolve({ left: true }).run(
              Command.map(NavigationUnblocked.make({}), () => Message.CouldLeave()),
            ),
          Overtaken: () => $.evolve({ saving: false, overtaken: true }),
          Failed: ({ message }) => $.evolve({ saving: false, problem: message }),
        }),
      KeptSkill: ($) =>
        $.evolve({ saving: true, problem: null }).run(
          Command.map(
            EditSkill.make({
              owner: $.props.owner,
              name: $.props.name,
              edit: SkillEdit.Discard({ seen: null }),
            }),
            (outcome) => Message.Kept({ outcome }),
          ),
        ),
      Kept: ($, { outcome }) =>
        EditOutcome.match(outcome, {
          Saved: () => $.evolve({ saving: false }),
          Overtaken: () =>
            $.evolve({
              saving: false,
              problem: "The draft changed again, so nothing was changed. Check it, then try again.",
            }),
          Failed: ({ message }) => $.evolve({ saving: false, problem: message }),
        }),
      AskedToLeave: ($, { leaving }) => {
        const isUntouched = $.model.text === ($.model.saved ?? "");

        if (isUntouched && leaving === "latest") {
          return $.evolve(latestOf($.props.file));
        }

        return isUntouched && leaving === "closing"
          ? $.evolve({ left: true }).emit(Events.Closed())
          : $.evolve({ leaving });
      },
      CouldLeave: ($) => $.evolve({ saving: false }).emit(Events.Closed()),
      Stayed: ($) => $.evolve({ leaving: null }),
      Discarded: ($) => {
        const { leaving } = $.model;

        if (leaving === null) {
          return $.model;
        }

        if (leaving === "latest") {
          return $.evolve(latestOf($.props.file));
        }

        const left = $.evolve({ leaving: null, left: true });

        return leaving === "closing"
          ? left.emit(Events.Closed())
          : left.run(Router.Retry.make({ attempt: leaving }).pipe(Command.asNoop));
      },
    },
    subscriptions: ({ model: { saved, text, left } }) => [
      saved !== null &&
        saved !== text &&
        !left &&
        Router.blocked("skill-editor", (attempt) => Message.AskedToLeave({ leaving: attempt })),
    ],
    view: (h, model) => {
      const { base, saved, form, text, unreadable, problem, leaving } = model;
      const { name, path, file, removed } = h.props;
      const busy = model.saving;
      const changed = saved !== null && (saved !== text || base === null);
      const drawn = isMarkdown(path);
      const read = h.queries.contents;
      const preview = loadedValue(h.queries.preview);
      const bytes = new TextEncoder().encode(writeForm(text, form)).length;

      const overtaken =
        !busy &&
        (removed || model.overtaken || (file?.checksum ?? null) !== (base?.checksum ?? null));

      const whatChanged = () => {
        if (removed) {
          return "This skill was removed in the draft after you opened it. Keep it in the set to save your edits.";
        }

        return file
          ? "This file changed in the draft after you opened it."
          : "This file was removed from the draft after you opened it.";
      };

      const body = () => {
        if (unreadable) {
          return h.p
            .class("grid min-h-60 place-content-center p-6 text-center text-ink-muted")
            .children(
              `This file can’t be edited here. It isn’t text, or it’s over ${formatBytes(largestShownFile)}.`,
            );
        }

        if (saved === null) {
          return AsyncResult.isFailure(read)
            ? previewFailure(h, { retrying: read.waiting, retry: Message.Retried() })
            : paneLoadingMark(h, "Hub", "size-full");
        }

        return [
          h.textarea
            .key("write")
            .attrs({
              "aria-label": `Text of ${path}`,
              autocomplete: "off",
              autofocus: "",
              dir: "auto",
              readonly: busy ? "" : undefined,
              "data-hidden": model.pane === "write" ? undefined : "",
              "data-unsaved": saved !== text && !model.left ? "" : undefined,
            })
            .onMount(warnBeforeUnload())
            .value(text)
            .on("input", ({ value }) => Message.Typed({ text: value }))
            .class(
              pane +
                "resize-none overflow-auto overscroll-contain bg-surface p-4 font-mono text-[0.8125rem] leading-relaxed focus-visible:-outline-offset-2 pointer-coarse:text-base sm:p-5",
            ),
          drawn &&
            h.div
              .key("preview")
              .attrs({
                role: "region",
                tabindex: "0",
                "aria-label": "Preview",
                "data-hidden": model.pane === "preview" ? undefined : "",
              })
              .class(
                pane +
                  "overflow-auto overscroll-contain border-line px-5 py-4 text-[0.9375rem] leading-relaxed focus-visible:-outline-offset-2 md:border-s",
              )
              .children(
                preview &&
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
        ];
      };

      const notice = h.div.class(
        "flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line bg-canvas px-4 py-2.5",
      );

      return h.section
        .attr("aria-label", `Edit ${path}`)
        .on(
          "keydown",
          ({ key, ctrl, meta, composing }) =>
            (ctrl || meta) && !composing && leaving === null && key.toLowerCase() === "s"
              ? Message.RequestedSave({ replacing: false })
              : undefined,
          { preventDefault: true },
        )
        .class(
          "flex h-[75dvh] min-h-80 min-w-0 flex-col overflow-hidden rounded-xl border border-line bg-surface text-sm lg:h-[calc(100dvh-var(--app-header-height)-9rem)]",
        )
        .children(
          h.div
            .class(
              "flex min-h-12 flex-wrap items-center gap-x-3 gap-y-2 border-b border-line p-2 ps-4",
            )
            .children(
              h.p
                .attrs({ dir: "ltr", title: path })
                .class("min-w-24 flex-1 truncate font-medium")
                .children(showInvisibleInPath(path)),
              saved !== null &&
                h.p
                  .class("text-[0.8125rem] text-ink-muted tabular-nums")
                  .children(
                    formatBytes(bytes),
                    name === "AGENTS.md" &&
                      " · Codex reads up to 32 KiB by default, including project instructions.",
                  ),
              h.div.class("ms-auto flex gap-2").children(
                Button(h, {
                  size: "compact",
                  disabled: busy,
                  onPress: Message.AskedToLeave({ leaving: "closing" }),
                }).children("Cancel"),
                Button(h, {
                  size: "compact",
                  tone: "primary",
                  disabled: !changed || busy,
                  focusableWhenDisabled: true,
                  onPress: Message.RequestedSave({ replacing: false }),
                }).children(busy ? "Saving…" : "Save to draft"),
              ),
            ),
          problem !== null &&
            notice.key("problem").attr("role", "alert").class("text-danger").children(problem),
          overtaken &&
            notice
              .key("overtaken")
              .attr("role", "status")
              .children(
                h.p.class("min-w-48 flex-1").children(whatChanged()),
                removed &&
                  Button(h, { size: "compact", onPress: Message.KeptSkill() }).children(
                    "Keep it in the set",
                  ),
                file &&
                  !removed &&
                  Button(h, {
                    size: "compact",
                    onPress: Message.AskedToLeave({ leaving: "latest" }),
                  }).children("Open the newer text"),
                changed &&
                  !removed &&
                  Button(h, {
                    size: "compact",
                    onPress: Message.RequestedSave({ replacing: true }),
                  }).children(file ? "Replace it with mine" : "Add it back"),
              ),
          drawn &&
            saved !== null &&
            h.div
              .key("panes")
              .attrs({ role: "group", "aria-label": "Show" })
              .class("flex shrink-0 border-b border-line md:hidden")
              .children(
                Pane.literals.map((choice) =>
                  h.button
                    .key(choice)
                    .attrs({
                      type: "button",
                      "aria-pressed": model.pane === choice ? "true" : "false",
                    })
                    .on("click", Message.Chose({ pane: choice }))
                    .class(paneButton)
                    .children(choice === "write" ? "Write" : "Preview"),
                ),
              ),
          h.div.key("text").class("flex min-h-0 flex-1").children(body()),
          Dialog(h, {
            key: "discard",
            title: "Discard unsaved edits?",
            open: leaving !== null,
            onClose: Message.Stayed(),
            content: [
              h.div
                .class("space-y-4 text-sm")
                .children(
                  h.p.children("What you typed here is lost. The shared draft stays as it is."),
                  h.div
                    .class("flex flex-wrap justify-end gap-2")
                    .children(
                      Button(h, { onPress: Message.Stayed() }).children("Keep editing"),
                      Button(h, { tone: "danger", onPress: Message.Discarded() }).children(
                        "Discard edits",
                      ),
                    ),
                ),
            ],
          }),
        );
    },
  })
  .pipe(
    Component.provide([
      ReadSkillFile.layer,
      DraftPreview.layer,
      EditSkill.layer,
      NavigationUnblocked.layer,
    ]),
  );
