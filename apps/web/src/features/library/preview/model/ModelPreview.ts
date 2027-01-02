import { Effect, Queue, Schema, Stream } from "effect";
import { Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Minus, Move, Plus } from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { UploadedImage } from "@fleetfrog/protocol/domain/uploadedImage";
import { LibraryKind } from "@fleetfrog/protocol/library/libraryFiles";

import { kinds } from "../../libraryTypes.ts";
import { fileBeside } from "../fileBeside.ts";
import { PreviewFile } from "../previewFile.ts";
import { previewLoading, previewNotice } from "../previewNotice.ts";
import { previewAdvice, PreviewPlace } from "../previewPlace.ts";
import { optionalPicture } from "../takePicture.ts";
import { drawModel } from "./drawModel.ts";
import { largestModel, ModelTooLarge } from "./modelLimits.ts";
import { modelViews } from "./modelScene.ts";
import { readModel } from "./readModel.ts";

const View = Schema.Literals(["corner", "front", "side", "top"]);
const Format = Schema.Literals(["stl", "3mf", "obj", "glb", "gltf"]);
const Step = Schema.Literals([-1, 0, 1]);
const Steps = Schema.Struct({ across: Schema.Int, up: Schema.Int });
type Steps = typeof Steps.Type;

const Drawing = UiSchema.TaggedEnum({
  Loading: {},
  Shown: { size: Schema.Array(Schema.Finite) },
  TooLarge: {},
  Incomplete: {},
  Failed: {},
});
type Drawing = typeof Drawing.Type;

class ModelIncomplete extends Schema.TaggedError<
  ModelIncomplete,
  { readonly brand: unique symbol }
>()("ModelIncomplete", {}) {}

const Pictured = { Pictured: { image: UploadedImage } };

const Message = UiSchema.TaggedEnum({
  ...Pictured,
  Changed: { drawing: Drawing },
  Turned: { view: View },
  ChangedArrows: { moving: Schema.Boolean },
  Nudged: { across: Step, up: Step },
  Zoomed: { by: Schema.Literals([1, -1]) },
});

type Message = typeof Message.Type;

const Events = UiSchema.TaggedEnum({ ...Pictured, Failed: {} });

const zoomStep = 1.35;
const turnStep = Math.PI / 12;
const moveStep = 48;

const nudges = [
  { name: "left", icon: ArrowLeft, across: -1, up: 0 },
  { name: "right", icon: ArrowRight, across: 1, up: 0 },
  { name: "up", icon: ArrowUp, across: 0, up: 1 },
  { name: "down", icon: ArrowDown, across: 0, up: -1 },
] as const;

const addSteps = (to: Steps, by: Steps): Steps => ({
  across: to.across + by.across,
  up: to.up + by.up,
});

const stepsBetween = (from: Steps, to: Steps): Steps => ({
  across: to.across - from.across,
  up: to.up - from.up,
});

const showModel = Mount.makeStream(
  "ShowModel",
  {
    args: {
      address: Schema.String,
      format: Format,
      path: Schema.String,
      files: Schema.Array(PreviewFile),
      view: View,
      turns: Schema.Int,
      zoom: Schema.Int,
      turned: Steps,
      moved: Steps,
      pageScrolls: Schema.Boolean,
      wantsPicture: Schema.Boolean,
    },
  },
  (
    container: HTMLElement,
    { address, format, path, files, turns, zoom, turned, moved, pageScrolls, wantsPicture },
    changes,
  ) =>
    Stream.callback<Message>(
      Effect.fnUntraced(
        function* (queue) {
          const drawn = yield* Effect.acquireRelease(
            Effect.tryPromise({
              try: async (signal) => {
                const load = async (from: string) => {
                  const response = await fetch(from, { signal });

                  if (!response.ok) {
                    throw new Error("The file didn't load.");
                  }

                  return response.arrayBuffer();
                };

                const bytes = await load(address);
                let room = largestModel - bytes.byteLength;

                const model = await readModel(bytes, format, async (url) => {
                  const beside = fileBeside(files, path, url);

                  if (beside === undefined || beside.missing) {
                    throw new ModelIncomplete();
                  }

                  room -= beside.size;

                  if (room < 0) {
                    throw new ModelTooLarge();
                  }

                  return load(beside.address);
                });

                signal.throwIfAborted();

                return drawModel(model, container);
              },
              catch: (cause) => {
                if (cause instanceof ModelTooLarge) {
                  return Drawing.TooLarge();
                }

                return cause instanceof ModelIncomplete ? Drawing.Incomplete() : Drawing.Failed();
              },
            }),
            (model) => Effect.sync(model.close),
            { interruptible: true },
          );

          Queue.offerUnsafe(
            queue,
            Message.Changed({ drawing: Drawing.Shown({ size: drawn.size }) }),
          );

          drawn.leaveScrolling(pageScrolls);
          let applied = { turns, zoom, turned, moved };

          yield* Stream.runForEach(changes, (next) =>
            Effect.sync(() => {
              if (next.turns !== applied.turns) {
                drawn.look(next.view);
              }

              const turn = stepsBetween(applied.turned, next.turned);
              const move = stepsBetween(applied.moved, next.moved);

              drawn.turn(turn.across * turnStep, turn.up * turnStep);
              drawn.move(move.across * moveStep, move.up * moveStep);

              if (next.zoom !== applied.zoom) {
                drawn.zoom(zoomStep ** (next.zoom - applied.zoom));
              }

              drawn.leaveScrolling(next.pageScrolls);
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
  TooLarge: (advice: string) => `This model is too large to show here. ${advice}`,
  Incomplete: () =>
    "This model needs files that aren’t saved with it. Save it again in one folder with the files it names.",
  Failed: (advice: string) => `This file couldn’t be shown. ${advice}`,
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
    path: Schema.String,
    files: Schema.Array(PreviewFile),
    title: Schema.String,
    fileName: Schema.String,
    kind: LibraryKind,
    size: Schema.Int,
    place: PreviewPlace,
    pageScrolls: Schema.Boolean,
    wantsPicture: Schema.Boolean,
  }),
  model: Schema.Struct({
    drawing: Drawing,
    view: View,
    turns: Schema.Int,
    zoom: Schema.Int,
    moving: Schema.Boolean,
    turned: Steps,
    moved: Steps,
  }),
  message: Message,
  events: Events,
}).make({
  init: ({ props: { size } }) => ({
    drawing: size > largestModel ? Drawing.TooLarge() : Drawing.Loading(),
    view: "corner" as const,
    turns: 0,
    zoom: 0,
    moving: false,
    turned: { across: 0, up: 0 },
    moved: { across: 0, up: 0 },
  }),
  update: {
    Changed: ($, { drawing }) =>
      drawing._tag === "Failed"
        ? $.evolve({ drawing }).emit(Events.Failed())
        : $.evolve({ drawing }),
    Pictured: ($, { image }) => $.emit(Events.Pictured({ image })),
    Turned: ($, { view }) => $.evolve({ view, turns: (turns) => turns + 1 }),
    ChangedArrows: ($, { moving }) => $.evolve({ moving }),
    Nudged: ($, by) =>
      $.model.moving
        ? $.evolve({ moved: (moved) => addSteps(moved, by) })
        : $.evolve({ turned: (turned) => addSteps(turned, by) }),
    Zoomed: ($, { by }) => $.evolve({ zoom: (zoom) => zoom + by }),
  },
  view: (h, { drawing, view, turns, zoom, moving, turned, moved }) => {
    const {
      address,
      format,
      path,
      files,
      title,
      fileName,
      kind,
      place,
      pageScrolls,
      wantsPicture,
    } = h.props;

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
              : previewNotice(
                  h,
                  kinds[kind].icon,
                  fileName,
                  notes[drawing._tag](previewAdvice[place].open),
                ),
          ),
      drawing._tag !== "TooLarge" &&
        h.div
          .key("model")
          .attrs({
            role: "img",
            "aria-label": dimensions === "" ? title : `${title}, ${dimensions}`,
          })
          .class(
            "absolute inset-x-0 top-0 overflow-hidden " +
              (pageScrolls ? "bottom-14 @max-[29rem]/page:bottom-22" : "bottom-0"),
          )
          .onMount(
            showModel({
              address,
              format,
              path,
              files,
              view,
              turns,
              zoom,
              turned,
              moved,
              pageScrolls,
              wantsPicture,
            }),
          ),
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
              h.button
                .key("moving")
                .attrs({
                  type: "button",
                  "aria-label": "Arrows move the model",
                  title: "Arrows move the model",
                  "aria-pressed": moving ? "true" : "false",
                })
                .on("click", Message.ChangedArrows({ moving: !moving }))
                .class(tool + " aria-pressed:bg-accent-soft aria-pressed:text-accent-text")
                .children(Icon(h, Move)),
              nudges.map(({ name, icon, ...by }) => {
                const label = `${moving ? "Move" : "Turn"} ${name}`;

                return h.button
                  .key(name)
                  .attrs({ type: "button", "aria-label": label, title: label })
                  .on("click", Message.Nudged(by))
                  .class(tool)
                  .children(Icon(h, icon));
              }),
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
