import { Effect, Queue, Schema, Stream } from "effect";
import { Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { UploadedImage } from "@fleetfrog/protocol/domain/uploadedImage";
import { LibraryKind } from "@fleetfrog/protocol/library/libraryFiles";

import { kinds } from "../../libraryTypes.ts";
import { previewLoading, previewNotice } from "../previewNotice.ts";
import { previewAdvice, PreviewPlace } from "../previewPlace.ts";
import { optionalPicture } from "../takePicture.ts";
import { drawPdf } from "./drawPdf.ts";

const Drawing = UiSchema.TaggedEnum({
  Loading: {},
  Shown: {},
  Locked: {},
  Failed: {},
});
type Drawing = typeof Drawing.Type;

const Reports = {
  Pictured: { image: UploadedImage },
  Measured: { height: Schema.Finite },
};

const Message = UiSchema.TaggedEnum({ Changed: { drawing: Drawing }, ...Reports });
type Message = typeof Message.Type;

const Events = UiSchema.TaggedEnum({ ...Reports, Failed: {} });

const showPdf = Mount.makeStream(
  "ShowPdf",
  { args: { address: Schema.String, wantsPicture: Schema.Boolean } },
  (container: HTMLElement, { address, wantsPicture }) =>
    Stream.callback<Message>(
      Effect.fnUntraced(
        function* (queue) {
          const drawn = yield* Effect.acquireRelease(
            Effect.sync(() => new AbortController()),
            (controller) => Effect.sync(() => controller.abort()),
          );

          const pdf = yield* Effect.tryPromise({
            try: () => drawPdf(address, container, drawn.signal),
            catch: (cause) =>
              cause instanceof Error && cause.name === "PasswordException"
                ? Drawing.Locked()
                : Drawing.Failed(),
          });

          Queue.offerUnsafe(queue, Message.Changed({ drawing: Drawing.Shown() }));
          Queue.offerUnsafe(queue, Message.Measured({ height: container.offsetHeight }));

          const image = wantsPicture ? yield* optionalPicture(pdf.picture) : null;

          if (image !== null) {
            Queue.offerUnsafe(queue, Message.Pictured({ image }));
          }
        },
        (drawing, queue) =>
          drawing.pipe(
            Effect.catch((failed) =>
              Effect.sync(() => Queue.offerUnsafe(queue, Message.Changed({ drawing: failed }))),
            ),
          ),
      ),
    ),
);

const notes = {
  Locked: "This PDF has a password.",
  Failed: "This file couldn’t be shown.",
};

export const PdfPreview = Html.component({
  name: "PdfPreview",
  props: Schema.Struct({
    address: Schema.String,
    fileName: Schema.String,
    kind: LibraryKind,
    place: PreviewPlace,
    wantsPicture: Schema.Boolean,
  }),
  model: Drawing,
  message: Message,
  events: Events,
}).make({
  init: () => Drawing.Loading(),
  update: {
    Changed: ($, { drawing }) =>
      drawing._tag === "Failed" ? $.set(drawing).emit(Events.Failed()) : $.set(drawing),
    Pictured: ($, { image }) => $.emit(Events.Pictured({ image })),
    Measured: ($, { height }) => $.emit(Events.Measured({ height })),
  },
  view: (h, drawing) => {
    const { address, fileName, kind, place, wantsPicture } = h.props;

    const isShown = drawing._tag === "Shown";

    return h.div
      .class("relative " + (drawing._tag === "Loading" ? "h-full overflow-hidden" : "min-h-full"))
      .children(
        !isShown &&
          h.div
            .key("note")
            .attr("role", "status")
            .class("absolute inset-0")
            .children(
              drawing._tag === "Loading"
                ? previewLoading(h)
                : previewNotice(
                    h,
                    kinds[kind].icon,
                    fileName,
                    `${notes[drawing._tag]} ${previewAdvice[place].open}`,
                  ),
            ),
        h.div
          .key("pages")
          .class("space-y-4 p-3 sm:p-5" + (isShown ? "" : " invisible"))
          .onMount(showPdf({ address, wantsPicture })),
      );
  },
});
