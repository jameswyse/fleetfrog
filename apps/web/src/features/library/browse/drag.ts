import { Effect, Predicate, Queue, Stream } from "effect";
import { Mount, UiSchema } from "effect/ui";

import { Choice } from "../adding/chosenFiles.ts";
import { filesIn } from "../adding/droppedFiles.ts";
import { Destination, toPlace } from "./location.ts";

export const Drop = UiSchema.TaggedEnum({
  Started: {},
  Ended: {},
  Moved: { to: Destination },
  Uploaded: { to: Destination, choice: Choice },
  Unreadable: {},
});
type Drop = typeof Drop.Type;

export const trackDrops = Mount.makeStream("Library/drop", {}, (root: HTMLElement) =>
  Stream.callback<Drop>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const controller = new AbortController();
        const opts = { signal: controller.signal };
        let target: Element | null = null;
        let internal = false;
        let active = false;

        const clear = () => {
          target?.removeAttribute("data-drop");
          target = null;
        };

        const end = () => {
          clear();

          if (active) {
            Queue.offerUnsafe(queue, Drop.Ended());
          }

          active = false;
          internal = false;
        };

        const over = (event: DragEvent) => {
          if (!event.dataTransfer || (!internal && !event.dataTransfer.types.includes("Files"))) {
            return;
          }

          event.preventDefault();

          if (!active) {
            active = true;
            Queue.offerUnsafe(queue, Drop.Started());
          }

          event.dataTransfer.dropEffect = internal ? "move" : "copy";

          const next =
            event.target instanceof Element ? event.target.closest("[data-folder]") : null;

          if (next !== target) {
            clear();
            target = next;
            target?.setAttribute("data-drop", "");
          }
        };

        root.addEventListener(
          "dragstart",
          (event) => {
            if (
              !(
                event.target instanceof Element &&
                event.target.closest('[data-entry][draggable="true"]')
              ) ||
              !event.dataTransfer
            ) {
              return;
            }

            internal = true;
            event.dataTransfer.effectAllowed = "move";
            event.dataTransfer.setData("text/plain", event.target.textContent);
            active = true;
            Queue.offerUnsafe(queue, Drop.Started());
          },
          opts,
        );
        root.addEventListener("dragover", over, opts);
        root.addEventListener(
          "dragleave",
          (event) => {
            if (!(event.relatedTarget instanceof Node && root.contains(event.relatedTarget))) {
              clear();

              if (!internal) {
                end();
              }
            }
          },
          opts,
        );
        root.addEventListener(
          "drop",
          (event) => {
            if (!active) {
              return;
            }

            event.preventDefault();
            const to = toPlace(target?.getAttribute("data-folder") ?? "");

            if (internal) {
              if (to) {
                Queue.offerUnsafe(queue, Drop.Moved({ to }));
              }
            } else {
              const entries = Array.from(
                event.dataTransfer?.items ?? [],
                (item) => item.webkitGetAsEntry() ?? item.getAsFile(),
              ).filter(Predicate.isNotNull);

              void filesIn(entries).then(
                (choice) => Queue.offerUnsafe(queue, Drop.Uploaded({ to, choice })),
                () => Queue.offerUnsafe(queue, Drop.Unreadable()),
              );
            }

            end();
          },
          opts,
        );
        window.addEventListener("dragend", end, opts);

        return controller;
      }),
      (controller) => Effect.sync(() => controller.abort()),
    ).pipe(Effect.andThen(Effect.never)),
  ),
);

export const dragSource = Mount.makeStream("Library/dragSource", {}, (list: HTMLElement) =>
  Stream.callback<string>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const controller = new AbortController();
        list.addEventListener(
          "dragstart",
          (event) => {
            const row =
              event.target instanceof Element
                ? event.target.closest<HTMLElement>('[data-entry][draggable="true"]')
                : null;

            if (row?.dataset.entry && row.closest("[data-entry-list]") === list.parentElement) {
              Queue.offerUnsafe(queue, row.dataset.entry);
            }
          },
          { signal: controller.signal },
        );

        return controller;
      }),
      (controller) => Effect.sync(() => controller.abort()),
    ).pipe(Effect.andThen(Effect.never)),
  ),
);
