import { Mount, type Renderer, type View } from "effect/ui";
import { X } from "lucide";

import { DialogFrame } from "./DialogFrame.ts";
import { editorHistory } from "./editorHistory.ts";
import { Icon } from "./Icon.ts";

import type { Html } from "effect/ui/html";

export function Dialog<M, R>(
  h: Html.H<M>,
  options: {
    key: string;
    title: string;
    heading?: Renderer.Ref<HTMLHeadingElement>;
    editor?: boolean;
    fill?: boolean;
    subject?: string | undefined;
    open: boolean;
    onClose: M;
    dismissible?: boolean;
    returnFocus?: boolean;
    describedBy?: string;
    placement?: "centre" | "side";
    content: View.Children<M, R>;
  },
) {
  const position =
    options.placement === "side"
      ? "ms-auto me-0 h-dvh max-h-dvh w-full max-w-2xl rounded-none border-s"
      : options.editor
        ? "m-auto max-h-[calc(100dvh-3rem)] w-[min(36rem,calc(100vw-3rem))] rounded-xl border"
        : "m-auto max-h-[calc(100dvh-2rem)] w-[min(36rem,calc(100vw-2rem))] max-xs:w-[calc(100vw-1rem)] rounded-xl border";

  const dismissible = options.dismissible !== false;

  const heading = options.heading
    ? h.h2.ref(options.heading).attrs({ tabindex: "-1", autofocus: "" })
    : h.h2;

  const body = h.div.class(
    "px-5 py-4 max-xs:px-3",
    options.fill && "flex min-h-0 flex-1 flex-col short:py-1",
  );

  return DialogFrame(h, {
    key: options.key,
    open: options.open,
    onClose: dismissible ? options.onClose : undefined,
    closesOnPressOutside: options.editor === true,
    returnFocus: options.returnFocus,
    describedBy: options.describedBy,
    className:
      "scroll-pt-17 overflow-y-auto overscroll-contain text-start " +
      position +
      (options.fill ? " flex h-[38rem] flex-col" : ""),
    content: (p) => [
      h.div
        .class(
          "sticky top-0 z-10 flex shrink-0 items-center justify-between gap-4 border-b border-line bg-surface px-5 py-4 max-md:py-3 max-xs:gap-1 max-xs:px-3",
          options.fill && "short:py-1",
        )
        .children(
          p
            .title(
              heading.class(
                "max-h-[40dvh] min-w-0 overflow-y-auto text-base font-semibold wrap-anywhere max-xs:wrap-break-word",
              ),
            )
            .children(
              options.title,
              options.subject !== undefined &&
                h.span
                  .attr("dir", "auto")
                  .class("mt-0.5 line-clamp-2 text-sm font-normal text-ink-muted")
                  .children(options.subject),
            ),
          dismissible &&
            p
              .close(
                h.button
                  .attr("aria-label", "Close")
                  .class(
                    "grid size-9 max-md:size-11 shrink-0 place-items-center rounded-md text-ink-muted hover:bg-surface-raised hover:text-ink",
                  ),
              )
              .children(Icon(h, X)),
        ),
      (options.editor
        ? body
            .attr("data-block-dismiss", dismissible ? undefined : "")
            .onMount(editorHistory({}).pipe(Mount.map(() => options.onClose)))
        : body
      ).children(options.content),
    ],
  });
}
