import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { withPrevious } from "#/rpc/keepLoaded.ts";
import { RefreshNotice } from "#/ui/RefreshNotice.ts";

import { colourFile } from "../../code/colourCode.ts";
import { changedMark, changedOn } from "../../markdown/followedViews.ts";
import { changedText } from "./changedText.ts";
import { cutNotice } from "./cutNotice.ts";
import { holdTextPlace, textRevision } from "./holdTextPlace.ts";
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
  changes: Schema.Array(Schema.Struct({ from: Schema.Int, to: Schema.Int })),
  revision: Schema.Int,
});

export const TextPreview = Html.component({
  name: "TextPreview",
  props: Schema.Struct({
    file: PreviewFile,
    place: PreviewPlace,
    standaloneFrom: Schema.optionalKey(Schema.String),
  }),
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
          return $.evolve({ shown: { text, changes: [], revision: 0 } });
        }

        if (shown.text === text) {
          return $.model;
        }

        const changes = changedText(shown.text, text);

        return $.evolve({ shown: { text, changes, revision: shown.revision + 1 } }).emit(
          Events.Changed({ marked: changes.length > 0 }),
        );
      },
      Failed: ($, failed) => $.emit(failed),
      Retried: ($, retried) => $.emit(retried),
      Measured: ($, measured) => $.emit(measured),
    },
    view: (h, { shown }) => {
      const { file, place, standaloneFrom } = h.props;
      const text = withPrevious(h.queries.text, shown?.text ?? null);

      if (shown === null) {
        return AsyncResult.isFailure(text)
          ? previewFailure(h, { retrying: text.waiting, retry: Message.Retried() })
          : previewLoading(h);
      }

      const { changes, revision } = shown;

      const pieces = changes.flatMap(({ from, to }, index) => [
        shown.text.slice(changes[index - 1]?.to ?? 0, from),
        h.span
          .key(String(index))
          .attr(changedMark, changedOn(revision))
          .children(shown.text.slice(from, to)),
      ]);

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
                  .attrs({ dir: "auto", [textRevision]: String(revision) })
                  .onMount(holdTextPlace())
                  .class(
                    "font-mono text-[0.8125rem] leading-relaxed wrap-anywhere whitespace-pre-wrap",
                  )
                  .children(
                    h.code
                      .onMount(
                        colourFile({ code: shown.text, path: file.path, marks: String(revision) }),
                      )
                      .children(...pieces, shown.text.slice(changes.at(-1)?.to ?? 0)),
                  ),
            cutNotice(h, file.size, place, standaloneFrom),
          ),
      );
    },
  })
  .pipe(Component.provide(ReadText.layer));
