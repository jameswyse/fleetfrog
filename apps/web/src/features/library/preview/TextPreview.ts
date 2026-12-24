import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, Mount, UiSchema } from "effect/ui";
import { Html, Markdown, MarkdownParser } from "effect/ui/html";

import { Button } from "#/ui/Button.ts";
import { formatBytes } from "#/ui/formatBytes.ts";
import { addressUnder } from "@fleetfrog/protocol/library/libraryItem";
import { ShownFile } from "@fleetfrog/protocol/library/shownItem";

import { markdownViews } from "../../markdown/markdownViews.ts";
import { countingHighlighter } from "../../sessions/highlighted.ts";
import { fileBeside } from "./fileBeside.ts";
import { measureHeight } from "./measureHeight.ts";
import { previewLoading } from "./previewNotice.ts";
import { previewAdvice, PreviewPlace } from "./previewPlace.ts";
import { ReadText, shownTextBytes } from "./ReadText.ts";

const headingTags = { 1: "h2", 2: "h3", 3: "h4", 4: "h5", 5: "h6", 6: "h6" } as const;

const headingSizes = {
  1: "text-2xl",
  2: "text-xl",
  3: "text-lg",
  4: "text-base",
  5: "text-sm",
  6: "text-sm",
} as const;

const Message = UiSchema.TaggedEnum({
  Failed: {},
  Retried: {},
  OpenedFile: { path: Schema.String },
  Measured: { height: Schema.Finite },
});
type Message = typeof Message.Type;

function documentViews(
  folder: string,
  files: ReadonlyArray<ShownFile>,
  path: string,
): Partial<Markdown.Views<Message>> {
  const views = markdownViews<Message>(countingHighlighter(""));

  return {
    ...views,
    Heading: (h, { level }, content) =>
      h[headingTags[level]]
        .class(`pt-3 font-semibold text-balance first:pt-0 ${headingSizes[level]}`)
        .children(content),
    Image: (h, image) => {
      const file = fileBeside(files, path, image.url);

      return file?.mediaType.startsWith("image/") && !file.missing
        ? h.img
            .attrs({
              src: addressUnder(folder, file.path),
              alt: image.alt,
              loading: "lazy",
              decoding: "async",
            })
            .class("inline-block max-h-[70dvh] max-w-full rounded-md")
        : views.Image(h, image);
    },
    Link: (h, link, content) => {
      const file = fileBeside(files, path, link.url);

      return file === undefined
        ? views.Link(h, link, content)
        : h.button
            .attr("type", "button")
            .on("click", Message.OpenedFile({ path: file.path }))
            .class("inline text-start text-accent-text underline underline-offset-2")
            .children(content);
    },
  };
}

export const TextPreview = Html.component({
  name: "TextPreview",
  props: Schema.Struct({
    folder: Schema.String,
    path: Schema.String,
    size: Schema.Int,
    format: Schema.Literals(["markdown", "text"]),
    files: Schema.Array(ShownFile),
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
      OpenedFile: ($, opened) => $.emit(opened),
      Measured: ($, measured) => $.emit(measured),
    },
    view: (h) => {
      const { folder, path, size, format, files, place } = h.props;
      const { text } = h.queries;
      const centred = "grid size-full place-content-center justify-items-center gap-3 p-6";

      if (AsyncResult.isFailure(text)) {
        return h.div
          .class(centred + " text-center")
          .children(
            h.p
              .attr("role", "alert")
              .children("Couldn’t load this file. Check your connection and try again."),
            Button(h, { disabled: text.waiting, onPress: Message.Retried() }).children("Try again"),
          );
      }

      if (!AsyncResult.isSuccess(text)) {
        return previewLoading(h);
      }

      if (text.value === "") {
        return h.p.class(centred + " text-ink-muted").children("This file is empty.");
      }

      const cut =
        size > shownTextBytes &&
        h.p
          .key("cut")
          .class("border-t border-line pt-4 text-ink-muted")
          .children(
            `This is the first ${formatBytes(shownTextBytes)} of ${formatBytes(size)}. ${previewAdvice[place].readRest}`,
          );

      const measured = measureHeight().pipe(Mount.map((height) => Message.Measured({ height })));

      return h.div.class("min-h-full bg-surface").children(
        format === "markdown"
          ? h.div
              .key("markdown")
              .onMount(measured)
              .class(
                "mx-auto max-w-3xl space-y-4 px-5 py-6 text-[0.9375rem] leading-relaxed sm:px-8",
              )
              .children(
                Markdown.view(
                  h,
                  MarkdownParser.parseMarkdownLenient(text.value, { islands: {} }).document,
                  { views: documentViews(folder, files, path) },
                )
                  .attr("dir", "auto")
                  .class("space-y-3 wrap-break-word"),
                cut,
              )
          : h.div
              .key("text")
              .onMount(measured)
              .class("space-y-4 p-4 sm:p-5")
              .children(
                h.pre
                  .attr("dir", "auto")
                  .class(
                    "font-mono text-[0.8125rem] leading-relaxed wrap-anywhere whitespace-pre-wrap",
                  )
                  .children(text.value),
                cut,
              ),
      );
    },
  })
  .pipe(Component.provide(ReadText.layer));
