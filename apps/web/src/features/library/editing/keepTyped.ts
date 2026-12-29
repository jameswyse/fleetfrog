import { Effect, Queue, Stream } from "effect";
import { Mount } from "effect/ui";

import { ReadingPosition } from "../preview/readingPosition.ts";
import { discardedDraft, dropDraft, keepDraft } from "./drafts.ts";
import { Base } from "./editText.ts";
import { resumeReading } from "./selectText.ts";

const pause = 400;

export const keepTyped = Mount.makeStream(
  "KeepTyped",
  { args: { base: Base, position: ReadingPosition } },
  (
    element: HTMLElement,
    { position, base: { text: saved, form, sha256, draftKey, version, resumed } },
  ) =>
    Stream.callback<{ readonly kept: boolean }>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          if (element instanceof HTMLTextAreaElement) {
            resumeReading(element, position);
          }

          const listeners = new AbortController();
          const { signal } = listeners;
          let waiting: ReturnType<typeof setTimeout> | undefined;
          let typed = false;
          let discardedElsewhere = false;

          const store = ({ value }: HTMLTextAreaElement) => {
            if (value === saved) {
              dropDraft({ draftKey, ...(resumed && { resumed }) });
              Queue.offerUnsafe(queue, { kept: true });
            } else {
              const kept = keepDraft(
                draftKey,
                {
                  text: value,
                  form,
                  sha256,
                  ...(version && { version }),
                },
                resumed,
              );

              Queue.offerUnsafe(queue, { kept });
            }
          };

          const keep = () => {
            if (typed && element instanceof HTMLTextAreaElement && !element.readOnly) {
              typed = false;
              store(element);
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
              if (key !== draftKey) {
                return;
              }

              if (newValue === discardedDraft) {
                typed = false;
                discardedElsewhere = true;

                return;
              }

              if (
                newValue === null &&
                !discardedElsewhere &&
                element instanceof HTMLTextAreaElement
              ) {
                store(element);
              }

              discardedElsewhere = false;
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
