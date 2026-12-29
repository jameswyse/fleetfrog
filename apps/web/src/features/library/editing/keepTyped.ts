import { Effect, Queue, Stream } from "effect";
import { Mount } from "effect/ui";

import { ReadingPosition } from "../preview/readingPosition.ts";
import {
  draftText,
  draftWrites,
  dropDraft,
  finishesDraft,
  freedDraftSpace,
  keepDraft,
  matchingDraftKeys,
  removedDraft,
  revisions,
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
          if (!(element instanceof HTMLTextAreaElement)) {
            return () => undefined;
          }

          resumeReading(element, position);
          const { text: saved, form, sha256, draftKey, version, resumed } = base;
          const listeners = new AbortController();
          const { signal } = listeners;
          let waiting: ReturnType<typeof setTimeout> | undefined;
          let typed = false;
          let current = revisions(draftKey)[0] ?? resumed;
          let shared = draftText(resumed?.value);
          const copies = new Set<string>();
          let needsWrite = resumed !== undefined;

          const report = (kept: boolean) => {
            typed = false;
            needsWrite = !kept;

            if (kept && element.value !== shared) {
              shared = undefined;
            }

            if (!kept) {
              for (const key of matchingDraftKeys(draftKey, element.value)) {
                copies.add(key);
              }
            }

            Queue.offerUnsafe(queue, { kept });
          };

          draftWrites.set(draftKey, (entry) => {
            current = entry ?? current;
            report(entry !== undefined);
          });

          const store = () => {
            const { value } = element;

            if (value === saved) {
              dropDraft(base);
              current = undefined;
              report(true);
            } else if (current !== resumed && value === draftText(current?.value)) {
              report(true);
            } else {
              keepDraft(
                draftKey,
                { text: value, form, sha256, ...(version && { version }) },
                resumed,
              );
            }
          };

          const keep = () => {
            if (typed && !element.readOnly) {
              store();
            }
          };

          element.addEventListener(
            "input",
            () => {
              copies.clear();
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
              if (finishesDraft(base, event, element.value)) {
                const mine = event.key === current?.key;

                if (mine) {
                  current = undefined;
                }

                if (
                  element.value === shared ||
                  ((mine || copies.has(event.key ?? "")) &&
                    element.value === draftText(event.oldValue))
                ) {
                  shared = undefined;
                  current = undefined;
                  dropDraft({ draftKey });
                  report(true);
                }
              } else if (removedDraft(current, event)) {
                current = undefined;
                shared = draftText(event.oldValue);
                store();
              } else if (needsWrite && freedDraftSpace(event)) {
                store();
              }
            },
            { signal },
          );
          window.addEventListener("pagehide", keep, { signal });
          document.addEventListener("visibilitychange", keep, { signal });

          return () => {
            clearTimeout(waiting);
            keep();
            draftWrites.delete(draftKey);
            listeners.abort();
          };
        }),
        (stop) => Effect.sync(stop),
      ).pipe(Effect.andThen(Effect.never)),
    ),
);
