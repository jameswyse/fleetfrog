import { Effect, Queue, Stream } from "effect";
import { Mount } from "effect/ui";

import { dropDraft, keepDraft } from "./drafts.ts";
import { Base } from "./editText.ts";

const pause = 400;

export const keepTyped = Mount.makeStream(
  "KeepTyped",
  { args: { base: Base } },
  (element: HTMLElement, { base: { text: saved, form, sha256, draftKey } }) =>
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

            if (element.readOnly) {
              return;
            }

            typed = false;

            if (element.value === saved) {
              dropDraft(draftKey);
              Queue.offerUnsafe(queue, { kept: true });
            } else {
              const kept = keepDraft(draftKey, { text: element.value, form, sha256 });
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
          element.addEventListener("blur", keep, { signal });
          window.addEventListener(
            "storage",
            ({ key, newValue }) => {
              if (key === draftKey && newValue === null) {
                typed = true;
                keep();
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
