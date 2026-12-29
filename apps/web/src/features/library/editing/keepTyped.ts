import { Effect, Queue, Stream } from "effect";
import { Mount } from "effect/ui";

import { ReadingPosition } from "../preview/readingPosition.ts";
import {
  discardsDraft,
  draftWrites,
  dropDraft,
  freedDraftSpace,
  keepDraft,
  matchesDraft,
  removedDraft,
} from "./drafts.ts";
import { Base } from "./editText.ts";
import { resumeReading } from "./selectText.ts";

const pause = 400;

export const keepTyped = Mount.makeStream(
  "KeepTyped",
  { args: { base: Base, position: ReadingPosition } },
  (element: HTMLElement, { position, base }) =>
    Stream.callback<{ readonly kept: boolean }>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          if (element instanceof HTMLTextAreaElement) {
            resumeReading(element, position);
          }

          const { text: saved, form, sha256, draftKey, version, resumed } = base;
          const listeners = new AbortController();
          const { signal } = listeners;
          let waiting: ReturnType<typeof setTimeout> | undefined;
          let typed = false;
          let lastWrite: "Kept" | "Restored" | "Failed" = "Kept";

          const kept = () => {
            lastWrite = "Kept";
            typed = false;
            Queue.offerUnsafe(queue, { kept: true });
          };

          draftWrites.addEventListener(draftKey, kept, { signal });

          const store = ({ value }: HTMLTextAreaElement) => {
            if (value === saved) {
              dropDraft(base);
              kept();
            } else {
              const stored = keepDraft(
                draftKey,
                {
                  text: value,
                  form,
                  sha256,
                  ...(version && { version }),
                },
                resumed,
              );

              if (!stored) {
                lastWrite = "Failed";
                Queue.offerUnsafe(queue, { kept: false });
              }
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
            (event) => {
              if (!(element instanceof HTMLTextAreaElement)) {
                return;
              }

              if (removedDraft(base, event)) {
                const unchanged = !typed && matchesDraft(event.oldValue, element.value);
                store(element);

                if (unchanged) {
                  lastWrite = "Restored";
                }
              } else if (!typed && lastWrite === "Restored" && discardsDraft(base, event)) {
                lastWrite = "Kept";
                dropDraft({ draftKey });
              } else if (lastWrite === "Failed" && freedDraftSpace(event)) {
                store(element);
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
