import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { addressUnder } from "@fleetfrog/protocol/library/libraryItem";

import { cutNotice } from "./cutNotice.ts";
import { measureHeight } from "./measureHeight.ts";
import { previewEmpty, previewFailure, previewLoading } from "./previewNotice.ts";
import { PreviewPlace } from "./previewPlace.ts";
import { ReadText } from "./ReadText.ts";

const Message = UiSchema.TaggedEnum({
  Failed: {},
  Retried: {},
  Measured: { height: Schema.Finite },
});

export const TextPreview = Html.component({
  name: "TextPreview",
  props: Schema.Struct({
    folder: Schema.String,
    path: Schema.String,
    size: Schema.Int,
    place: PreviewPlace,
  }),
  model: Schema.Null,
  message: Message,
  events: Message,
  queries: {
    text: {
      query: ReadText,
      args: ({ props: { folder, path, size } }) => ({ address: addressUnder(folder, path), size }),
      onChange: (text) => (AsyncResult.isFailure(text) ? Message.Failed() : undefined),
    },
  },
})
  .make({
    init: () => null,
    update: {
      Failed: ($, failed) => $.emit(failed),
      Retried: ($, retried) => $.emit(retried),
      Measured: ($, measured) => $.emit(measured),
    },
    view: (h) => {
      const { size, place } = h.props;
      const { text } = h.queries;

      if (AsyncResult.isFailure(text)) {
        return previewFailure(h, { retrying: text.waiting, retry: Message.Retried() });
      }

      if (!AsyncResult.isSuccess(text)) {
        return previewLoading(h);
      }

      if (text.value === "") {
        return previewEmpty(h);
      }

      return h.div.class("min-h-full bg-surface").children(
        h.div
          .onMount(measureHeight().pipe(Mount.map((height) => Message.Measured({ height }))))
          .class("space-y-4 p-4 sm:p-5")
          .children(
            h.pre
              .attr("dir", "auto")
              .class("font-mono text-[0.8125rem] leading-relaxed wrap-anywhere whitespace-pre-wrap")
              .children(text.value),
            cutNotice(h, size, place),
          ),
      );
    },
  })
  .pipe(Component.provide(ReadText.layer));
