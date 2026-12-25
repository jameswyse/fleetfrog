import { Effect, Queue, Schema, Stream } from "effect";
import { Mount } from "effect/ui";

import { keepDraft } from "./drafts.ts";
import { TextPlace } from "./SaveText.ts";
import { TextForm } from "./textForm.ts";

const pause = 400;

export const keepTyped = Mount.makeStream(
  "KeepTyped",
  { args: { place: TextPlace, form: TextForm, sha256: Schema.String } },
  (element: HTMLElement, { place, form, sha256 }) =>
    Stream.callback<{ readonly kept: boolean }>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const listeners = new AbortController();
          const { signal } = listeners;
          let waiting: ReturnType<typeof setTimeout> | undefined;

          const keep = () => {
            if (waiting === undefined) {
              return;
            }

            clearTimeout(waiting);
            waiting = undefined;

            if (element instanceof HTMLTextAreaElement && !element.readOnly) {
              const kept = keepDraft(place, { text: element.value, form, sha256 });
              Queue.offerUnsafe(queue, { kept });
            }
          };

          element.addEventListener(
            "input",
            () => {
              clearTimeout(waiting);
              waiting = setTimeout(keep, pause);
            },
            { signal },
          );
          window.addEventListener("pagehide", keep, { signal });
          document.addEventListener("visibilitychange", keep, { signal });

          return () => {
            keep();
            listeners.abort();
          };
        }),
        (stop) => Effect.sync(stop),
      ).pipe(Effect.andThen(Effect.never)),
    ),
);
