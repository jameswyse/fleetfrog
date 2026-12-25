import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Code, Maximize2 } from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { PanelLoading } from "#/ui/Loading.ts";

import { codeFrame, codeText } from "../../code/codeBlock.ts";
import { diagramDescription, heightKeptFor } from "./diagramSource.ts";
import { DrawDiagram } from "./DrawDiagram.ts";
import { watchScale } from "./watchScale.ts";

import type { IconNode } from "lucide";

import type { Drawing } from "./DrawDiagram.ts";

const Message = UiSchema.TaggedEnum({
  PressedSource: {},
  PressedFullSize: {},
  Fitted: { scale: Schema.Finite },
});
type Message = typeof Message.Type;

const Model = Schema.Struct({
  showsSource: Schema.Boolean,
  chosenSize: Schema.NullOr(Schema.Literals(["fitted", "full"])),
  scale: Schema.Finite,
});

const smallestReadable = 0.6;

const isFullSize = ({ chosenSize, scale }: typeof Model.Type) =>
  chosenSize === null ? scale < smallestReadable : chosenSize === "full";

const toggle = (
  h: Html.H<Message>,
  {
    label,
    icon,
    pressed,
    onPress,
  }: {
    readonly label: string;
    readonly icon: IconNode;
    readonly pressed: boolean;
    readonly onPress: Message;
  },
) =>
  h.button
    .key(label)
    .attrs({
      type: "button",
      "aria-label": label,
      title: label,
      "aria-pressed": pressed ? "true" : "false",
    })
    .on("click", onPress)
    .class(
      "relative grid size-7 place-items-center rounded-md after:absolute after:-inset-1 hover:bg-fill-hover hover:text-ink aria-pressed:bg-accent-soft aria-pressed:text-accent-text print:hidden",
    )
    .children(Icon(h, icon, "size-3.5"));

function picture(
  h: Html.H<Message>,
  { light, dark, width, height }: Drawing,
  { alt, fullSize, boxHeight }: { alt: string; fullSize: boolean; boxHeight: string },
) {
  const image = (address: string, className: string) =>
    h.img
      .attrs({ src: address, alt, width: String(width), height: String(height) })
      .class(
        `${className} print:h-auto! print:max-w-full! ` +
          (fullSize ? "m-auto max-w-none shrink-0" : "size-full object-scale-down"),
      );

  return h.div
    .key("picture")
    .attrs({ tabindex: "0", role: "region", "aria-label": "Diagram" })
    .class("flex overflow-auto overscroll-x-contain px-3 pb-3 -outline-offset-2 print:h-auto!")
    .style({ height: boxHeight })
    .onMount(watchScale({ width, height }).pipe(Mount.map((scale) => Message.Fitted({ scale }))))
    .children(
      image(light, "dark:hidden print:block!"),
      image(dark, "hidden dark:block print:hidden!"),
    );
}

export const Diagram = Html.component({
  name: "Diagram",
  props: Schema.Struct({ source: Schema.String }),
  model: Model,
  message: Message,
  queries: {
    drawing: { query: DrawDiagram, args: ({ props: { source } }) => ({ source }) },
  },
})
  .make({
    init: () => ({ showsSource: false, chosenSize: null, scale: 1 }),
    update: {
      PressedSource: ($) => $.evolve({ showsSource: !$.model.showsSource }),
      PressedFullSize: ($) => $.evolve({ chosenSize: isFullSize($.model) ? "fitted" : "full" }),
      Fitted: ($, { scale }) => $.evolve({ scale }),
    },
    view: (h, model) => {
      const { showsSource, scale } = model;
      const fullSize = isFullSize(model);
      const { source } = h.props;
      const { drawing } = h.queries;
      const boxHeight = `${heightKeptFor(source) / 16}rem`;
      const undrawn = AsyncResult.isFailure(drawing);

      const shown = () => {
        if (undrawn || showsSource) {
          return h.div
            .key("source")
            .class("grid print:h-auto!")
            .style({ height: boxHeight })
            .children(codeText(h, { code: source, language: "mermaid" }, [source]));
        }

        return AsyncResult.isSuccess(drawing)
          ? picture(h, drawing.value, {
              alt: diagramDescription(source),
              fullSize,
              boxHeight,
            })
          : h.div
              .key("loading")
              .class("grid place-content-center")
              .style({ height: boxHeight })
              .children(PanelLoading(h, "Drawing the diagram…", ""));
      };

      return codeFrame(
        h,
        {
          label: h.span
            .class("min-w-0 truncate")
            .children(undrawn ? "Couldn’t draw this diagram" : "Diagram"),
          code: source,
          key: "copy",
          background: "surface",
          buttons: [
            !undrawn &&
              !showsSource &&
              scale < 1 &&
              toggle(h, {
                label: "Show full size",
                icon: Maximize2,
                pressed: fullSize,
                onPress: Message.PressedFullSize(),
              }),
            !undrawn &&
              toggle(h, {
                label: "Show source",
                icon: Code,
                pressed: showsSource,
                onPress: Message.PressedSource(),
              }),
          ],
        },
        [shown()],
      );
    },
  })
  .pipe(Component.provide(DrawDiagram.layer));
