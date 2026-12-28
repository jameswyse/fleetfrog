import { Effect, Predicate, Queue, Stream } from "effect";
import { SecureRandom } from "effect/crypto";
import { Mount } from "effect/ui";

export const editorHistory = Mount.makeStream("EditorHistory", { args: {} }, (node: HTMLElement) =>
  Stream.callback<void>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const url = location.href;
        const id = SecureRandom.uuidV4Unsafe();
        const state: unknown = history.state;
        const entry = { ...(Predicate.isObject(state) && state), editor: id };
        const push = () => history.pushState(entry, "", url);

        const back = (event: PopStateEvent) => {
          if (location.href !== url) {
            return;
          }

          event.stopImmediatePropagation();

          if (node.hasAttribute("data-block-dismiss")) {
            push();
          } else {
            Queue.offerUnsafe(queue, undefined);
          }
        };

        push();
        window.addEventListener("popstate", back, true);

        return { id, back };
      }),
      ({ id, back }) =>
        Effect.sync(() => {
          window.removeEventListener("popstate", back, true);
          const current: unknown = history.state;

          if (Predicate.hasProperty(current, "editor") && current.editor === id) {
            history.back();
          }
        }),
    ),
  ),
);
