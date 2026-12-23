import { Effect, Queue, Schema, Stream } from "effect";
import { Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Minus, Plus } from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { UploadedImage } from "@fleetfrog/protocol/domain/uploadedImage";
import { LibraryKind } from "@fleetfrog/protocol/library/libraryFiles";

import { kinds } from "../../libraryTypes.ts";
import { previewLoading, previewNotice } from "../previewNotice.ts";
import { optionalPicture } from "../takePicture.ts";
import { drawModel, modelViews } from "./drawModel.ts";
import { largestModel, ModelTooLarge } from "./readModel.ts";

const View = Schema.Literals(["corner", "front", "side", "top"]);
const Format = Schema.Literals(["stl", "3mf"]);
const Step = Schema.Literals([-1, 0, 1]);

const Drawing = UiSchema.TaggedEnum({
  Loading: {},
  Shown: { size: Schema.Array(Schema.Finite) },
  TooLarge: {},
  Failed: {},
});
type Drawing = typeof Drawing.Type;

const Pictured = { Pictured: { image: UploadedImage } };

const Message = UiSchema.TaggedEnum({
  ...Pictured,
  Changed: { drawing: Drawing },
  Turned: { view: View },
  Nudged: { across: Step, up: Step },
  Zoomed: { by: Schema.Literals([1, -1]) },
});

type Message = typeof Message.Type;

const Events = UiSchema.TaggedEnum(Pictured);

const zoomStep = 1.35;
const nudgeStep = Math.PI / 12;

const nudges = [
  { name: "Turn left", icon: ArrowLeft, across: -1, up: 0 },
  { name: "Turn right", icon: ArrowRight, across: 1, up: 0 },
  { name: "Turn up", icon: ArrowUp, across: 0, up: 1 },
  { name: "Turn down", icon: ArrowDown, across: 0, up: -1 },
] as const;

const showModel = Mount.makeStream(
  "ShowModel",
  {
    args: {
      address: Schema.String,
      format: Format,
      view: View,
      turns: Schema.Int,
      zoom: Schema.Int,
      across: Schema.Int,
      up: Schema.Int,
      wantsPicture: Schema.Boolean,
    },
  },
  (container: HTMLElement, { address, format, turns, zoom, across, up, wantsPicture }, changes) =>
    Stream.callback<Message>(
      Effect.fnUntraced(
        function* (queue) {
          const drawn = yield* Effect.acquireRelease(
            Effect.tryPromise({
              try: async (signal) => {
                const response = await fetch(address, { signal });

                if (!response.ok) {
                  throw new Error("The file didn't load.");
                }

                return drawModel(await response.arrayBuffer(), format, container);
              },
              catch: (cause) =>
                cause instanceof ModelTooLarge ? Drawing.TooLarge() : Drawing.Failed(),
            }),
            (model) => Effect.sync(model.close),
            { interruptible: true },
          );

          Queue.offerUnsafe(
            queue,
            Message.Changed({ drawing: Drawing.Shown({ size: drawn.size }) }),
          );

          let applied = { turns, zoom, across, up };

          yield* Stream.runForEach(changes, (next) =>
            Effect.sync(() => {
              if (next.turns !== applied.turns) {
                drawn.look(next.view);
              }

              if (next.across !== applied.across || next.up !== applied.up) {
                drawn.turn(
                  nudgeStep * (next.across - applied.across),
                  nudgeStep * (next.up - applied.up),
                );
              }

              if (next.zoom !== applied.zoom) {
                drawn.zoom(zoomStep ** (next.zoom - applied.zoom));
              }

              applied = next;
            }),
          ).pipe(Effect.forkScoped);

          const image = wantsPicture ? yield* optionalPicture(drawn.picture) : null;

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
  TooLarge: "This model is too large to show here. Download it to open it.",
  Failed: "This file couldn’t be shown. Download it to open it.",
};

const tool =
  "grid min-h-8 min-w-8 place-items-center rounded-md px-2 text-[0.8125rem] font-medium hover:bg-surface-raised";

const length = (value: number) =>
  value.toLocaleString(undefined, { maximumSignificantDigits: value >= 100 ? 4 : 3 });

export const ModelPreview = Html.component({
  name: "ModelPreview",
  props: Schema.Struct({
    address: Schema.String,
    format: Format,
    title: Schema.String,
    fileName: Schema.String,
    kind: LibraryKind,
    size: Schema.Int,
    wantsPicture: Schema.Boolean,
  }),
  model: Schema.Struct({
    drawing: Drawing,
    view: View,
    turns: Schema.Int,
    zoom: Schema.Int,
    across: Schema.Int,
    up: Schema.Int,
  }),
  message: Message,
  events: Events,
}).make({
  init: ({ props: { size } }) => ({
    drawing: size > largestModel ? Drawing.TooLarge() : Drawing.Loading(),
    view: "corner" as const,
    turns: 0,
    zoom: 0,
    across: 0,
    up: 0,
  }),
  update: {
    Changed: ($, { drawing }) => $.evolve({ drawing }),
    Pictured: ($, { image }) => $.emit(Events.Pictured({ image })),
    Turned: ($, { view }) => $.evolve({ view, turns: (turns) => turns + 1 }),
    Nudged: ($, by) => $.evolve({ across: (across) => across + by.across, up: (up) => up + by.up }),
    Zoomed: ($, { by }) => $.evolve({ zoom: (zoom) => zoom + by }),
  },
  view: (h, { drawing, view, turns, zoom, across, up }) => {
    const { address, format, title, fileName, kind, wantsPicture } = h.props;
    const dimensions = drawing._tag === "Shown" ? drawing.size.map(length).join(" × ") : "";

    return h.div.class("relative size-full").children(
      drawing._tag !== "Shown" &&
        h.div
          .key("note")
          .attr("role", "status")
          .class("absolute inset-0")
          .children(
            drawing._tag === "Loading"
              ? previewLoading(h)
              : previewNotice(h, kinds[kind].icon, fileName, notes[drawing._tag]),
          ),
      drawing._tag !== "TooLarge" &&
        h.div
          .key("model")
          .attrs({
            role: "img",
            "aria-label": dimensions === "" ? title : `${title}, ${dimensions}`,
          })
          .class("absolute inset-0 overflow-hidden")
          .onMount(showModel({ address, format, view, turns, zoom, across, up, wantsPicture })),
      drawing._tag === "Shown" && [
        h.p
          .key("size")
          .attr("title", "Width, depth and height in the file’s own units")
          .class(
            "absolute start-3 top-3 rounded-md border border-line bg-surface px-2 py-1 text-[0.8125rem] text-ink-muted tabular-nums",
          )
          .children(dimensions),
        h.div
          .key("tools")
          .attrs({ role: "group", "aria-label": "View of the model" })
          .class(
            "absolute inset-x-0 bottom-3 mx-auto flex w-fit max-w-[calc(100%-1.5rem)] flex-wrap justify-center gap-0.5 rounded-lg border border-line bg-surface p-1",
          )
          .children(
            h.div.class("flex gap-0.5").children(
              View.literals.map((name) =>
                h.button
                  .key(name)
                  .attr("type", "button")
                  .on("click", Message.Turned({ view: name }))
                  .class(tool)
                  .children(modelViews[name].name),
              ),
            ),
            h.div.class("flex gap-0.5").children(
              nudges.map(({ name, icon, ...by }) =>
                h.button
                  .key(name)
                  .attrs({ type: "button", "aria-label": name, title: name })
                  .on("click", Message.Nudged(by))
                  .class(tool)
                  .children(Icon(h, icon)),
              ),
              h.button
                .key("out")
                .attrs({ type: "button", "aria-label": "Zoom out", title: "Zoom out" })
                .on("click", Message.Zoomed({ by: -1 }))
                .class(tool)
                .children(Icon(h, Minus)),
              h.button
                .key("in")
                .attrs({ type: "button", "aria-label": "Zoom in", title: "Zoom in" })
                .on("click", Message.Zoomed({ by: 1 }))
                .class(tool)
                .children(Icon(h, Plus)),
            ),
          ),
      ],
    );
  },
});
