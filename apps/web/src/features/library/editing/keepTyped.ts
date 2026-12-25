import { Effect, Queue, Schema, Stream } from "effect";
import { Mount } from "effect/ui";

import { dropDraft, keepDraft } from "./drafts.ts";
import { TextPlace } from "./SaveText.ts";
import { TextForm } from "./textForm.ts";

const pause = 400;

export const keepTyped = Mount.makeStream(
  "KeepTyped",
  {
    args: {
      place: TextPlace,
      saved: Schema.NullOr(Schema.String),
      form: TextForm,
      sha256: Schema.String,
    },
  },
  (element: HTMLElement, { place, saved, form, sha256 }) =>
    Stream.callback<{ readonly kept: boolean }>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const listeners = new AbortController();
          const { signal } = listeners;
          let waiting: ReturnType<typeof setTimeout> | undefined;
          let typed = false;

          const keep = () => {
            if (!typed || !(element instanceof HTMLTextAreaElement)) {
              return;
            }

            typed = false;

            if (element.readOnly) {
              return;
            }

            if (element.value === saved) {
              dropDraft(place);
              Queue.offerUnsafe(queue, { kept: true });
            } else {
              const kept = keepDraft(place, { text: element.value, form, sha256 });
              Queue.offerUnsafe(queue, { kept });
            }
          };

          element.addEventListener(
            "input",
            () => {
              typed = true;

              if (waiting === undefined) {
                keep();
                waiting = setTimeout(() => {
                  waiting = undefined;
                  keep();
                }, pause);
              }
            },
            { signal },
          );
          window.addEventListener("pagehide", keep, { signal });
          document.addEventListener("visibilitychange", keep, { signal });

          return () => {
            clearTimeout(waiting);
            keep();
            listeners.abort();
          };
        }),
        (stop) => Effect.sync(stop),
      ).pipe(Effect.andThen(Effect.never)),
    ),
);
