import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { RefreshNotice } from "#/ui/RefreshNotice.ts";

import { changedMark, changedOn } from "../../markdown/followedViews.ts";
import { changedText } from "./changedText.ts";
import { cutNotice } from "./cutNotice.ts";
import { holdTextPlace } from "./holdTextPlace.ts";
import { measureHeight } from "./measureHeight.ts";
import { PreviewFile } from "./previewFile.ts";
import { previewEmpty, previewFailure, previewLoading } from "./previewNotice.ts";
import { PreviewPlace } from "./previewPlace.ts";
import { ReadText } from "./ReadText.ts";

const Message = UiSchema.TaggedEnum({
  Read: { text: Schema.String },
  Failed: {},
  Retried: {},
  Measured: { height: Schema.Finite },
});

const Events = UiSchema.TaggedEnum({
  Changed: { marked: Schema.Boolean },
  Failed: {},
  Retried: {},
  Measured: { height: Schema.Finite },
});

const Shown = Schema.Struct({
  text: Schema.String,
  from: Schema.Int,
  to: Schema.Int,
  revision: Schema.Int,
});

export const TextPreview = Html.component({
  name: "TextPreview",
  props: Schema.Struct({ file: PreviewFile, place: PreviewPlace }),
  model: Schema.Struct({ shown: Schema.NullOr(Shown) }),
  message: Message,
  events: Events,
  queries: {
    text: {
      query: ReadText,
      args: ({ props: { file } }) => ({ address: file.address, size: file.size }),
      onChange: (text) =>
        AsyncResult.isFailure(text)
          ? Message.Failed()
          : AsyncResult.isSuccess(text) && !text.waiting
            ? Message.Read({ text: text.value })
            : undefined,
    },
  },
})
  .make({
    init: () => ({ shown: null }),
    update: {
      Read: ($, { text }) => {
        const { shown } = $.model;

        if (shown === null) {
          return $.evolve({ shown: { text, from: 0, to: 0, revision: 0 } });
        }

        if (shown.text === text) {
          return $.model;
        }

        const { from, to } = changedText(shown.text, text);

        return $.evolve({ shown: { text, from, to, revision: shown.revision + 1 } }).emit(
          Events.Changed({ marked: to > from }),
        );
      },
      Failed: ($, failed) => $.emit(failed),
      Retried: ($, retried) => $.emit(retried),
      Measured: ($, measured) => $.emit(measured),
    },
    view: (h, { shown }) => {
      const { file, place } = h.props;
      const { text } = h.queries;

      if (shown === null) {
        return AsyncResult.isFailure(text)
          ? previewFailure(h, { retrying: text.waiting, retry: Message.Retried() })
          : previewLoading(h);
      }

      const { from, to, revision } = shown;

      return h.div.class("min-h-full bg-surface").children(
        h.div
          .onMount(measureHeight().pipe(Mount.map((height) => Message.Measured({ height }))))
          .class("space-y-4 p-4 sm:p-5")
          .children(
            RefreshNotice(h, { subject: "this file", results: [text], onRetry: Message.Retried() }),
            shown.text === ""
              ? previewEmpty(h)
              : h.pre
                  .key("text")
                  .attr("dir", "auto")
                  .onMount(holdTextPlace())
                  .class(
                    "font-mono text-[0.8125rem] leading-relaxed wrap-anywhere whitespace-pre-wrap",
                  )
                  .children(
                    shown.text.slice(0, from),
                    revision > 0 &&
                      h.span
                        .key("changed")
                        .attr(changedMark, changedOn(revision))
                        .children(shown.text.slice(from, to)),
                    shown.text.slice(to),
                  ),
            cutNotice(h, file.size, place),
          ),
      );
    },
  })
  .pipe(Component.provide(ReadText.layer));
