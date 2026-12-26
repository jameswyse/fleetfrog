import { X } from "lucide";

import { DialogFrame } from "./DialogFrame.ts";
import { Icon } from "./Icon.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

export function Dialog<M, R>(
  h: Html.H<M>,
  options: {
    key: string;
    title: string;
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
      : "m-auto max-h-[calc(100dvh-2rem)] w-[min(36rem,calc(100vw-2rem))] max-xs:w-[calc(100vw-1rem)] rounded-xl border";

  return DialogFrame(h, {
    key: options.key,
    open: options.open,
    onClose: options.dismissible === false ? undefined : options.onClose,
    closesOnPressOutside: false,
    returnFocus: options.returnFocus,
    describedBy: options.describedBy,
    className: "scroll-pt-17 overflow-y-auto overscroll-contain " + position,
    content: (p) => [
      h.div
        .class(
          "sticky top-0 z-10 flex items-center justify-between gap-4 border-b border-line bg-surface px-5 py-4 max-xs:gap-1 max-xs:px-3",
        )
        .children(
          p
            .title(
              h.h2.class(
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
          options.dismissible !== false &&
            p
              .close(
                h.button
                  .attr("aria-label", "Close")
                  .class(
                    "grid size-9 shrink-0 place-items-center rounded-md text-ink-muted hover:bg-surface-raised hover:text-ink",
                  ),
              )
              .children(Icon(h, X)),
        ),
      h.div.class("px-5 py-4 max-xs:px-3").children(options.content),
    ],
  });
}
