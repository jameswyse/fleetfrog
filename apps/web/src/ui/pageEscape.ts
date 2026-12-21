import { Stream } from "effect";
import { Mount } from "effect/ui";

export function pageEscape<M>(
  name: string,
  message: M,
  fullscreen: (page: HTMLElement) => boolean,
) {
  return Mount.makeStream(name, { args: {} }, (page: HTMLElement) =>
    Stream.fromEventListener<KeyboardEvent>(window, "keydown").pipe(
      Stream.filter(
        (event) =>
          event.key === "Escape" &&
          !event.defaultPrevented &&
          !event.isComposing &&
          // oxlint-disable-next-line typescript/no-deprecated -- Safari can end composition with 229 after isComposing clears.
          event.keyCode !== 229 &&
          event.target instanceof Node &&
          (page.contains(event.target) || (fullscreen(page) && event.target === document.body)),
      ),
      Stream.map(() => message),
    ),
  );
}
