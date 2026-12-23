import { Effect, Queue, Schema, Stream } from "effect";
import { Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { LibraryKind } from "@fleetfrog/protocol/library/libraryFiles";

import { kinds } from "../../libraryTypes.ts";
import { previewLoading, previewNotice } from "../previewNotice.ts";
import { drawPdf } from "./drawPdf.ts";

const Drawing = UiSchema.TaggedEnum({
  Loading: {},
  Shown: {},
  Locked: {},
  Failed: {},
});
type Drawing = typeof Drawing.Type;

const Message = UiSchema.TaggedEnum({ Changed: { drawing: Drawing } });

const showPdf = Mount.makeStream(
  "ShowPdf",
  { args: { address: Schema.String } },
  (container: HTMLElement, { address }) =>
    Stream.callback<Drawing>(
      Effect.fnUntraced(function* (queue) {
        const drawn = yield* Effect.acquireRelease(
          Effect.sync(() => new AbortController()),
          (controller) => Effect.sync(() => controller.abort()),
        );

        const outcome = yield* Effect.tryPromise({
          try: () => drawPdf(address, container, drawn.signal),
          catch: (cause) =>
            cause instanceof Error && cause.name === "PasswordException"
              ? Drawing.Locked()
              : Drawing.Failed(),
        }).pipe(Effect.match({ onSuccess: () => Drawing.Shown(), onFailure: (failed) => failed }));

        Queue.offerUnsafe(queue, outcome);
      }),
    ),
);

const notes = {
  Locked: "This PDF has a password. Download it to open it.",
  Failed: "This file couldn’t be shown. Download it to open it.",
};

export const PdfPreview = Html.component({
  name: "PdfPreview",
  props: Schema.Struct({ address: Schema.String, fileName: Schema.String, kind: LibraryKind }),
  model: Drawing,
  message: Message,
}).make({
  init: () => Drawing.Loading(),
  update: { Changed: (_, { drawing }) => drawing },
  view: (h, drawing) => {
    const { address, fileName, kind } = h.props;

    return h.div.class("relative min-h-full").children(
      drawing._tag !== "Shown" &&
        h.div
          .key("note")
          .class("absolute inset-0")
          .children(
            drawing._tag === "Loading"
              ? previewLoading(h)
              : previewNotice(h, kinds[kind].icon, fileName, notes[drawing._tag]),
          ),
      h.div
        .key("pages")
        .class("space-y-4 p-3 sm:p-5")
        .onMount(
          showPdf({ address }).pipe(Mount.map((next) => Message.Changed({ drawing: next }))),
        ),
    );
  },
});
