import { Struct } from "effect";
import { View } from "effect/ui";
import { Dialog as KitDialog } from "effect/ui/kit";
import { X } from "lucide";

import { Icon } from "./Icon.ts";

import type { Html } from "effect/ui/html";

export function Dialog<M, R>(
  h: Html.H<M>,
  options: {
    key: string;
    title: string;
    describedBy?: string;
    open: boolean;
    onClose: M;
    dismissible?: boolean;
    returnFocus?: boolean;
    placement?: "centre" | "side";
    content: View.Children<M, R>;
  },
) {
  const position =
    options.placement === "side"
      ? "ms-auto me-0 h-dvh max-h-dvh w-full max-w-2xl rounded-none border-s"
      : "m-auto max-h-[calc(100dvh-2rem)] w-[min(36rem,calc(100vw-2rem))] max-xs:w-[calc(100vw-1rem)] rounded-xl border";

  const part = h.div.forward((node) => node.attr("style", undefined));

  const portal = h.div.forward((node) => {
    const element = View.build(node.attr("style", undefined), []);

    return {
      ...element,
      children: element.children.map((child) =>
        child._tag === "Element" && "data-dialog-blocker" in child.attrs
          ? {
              ...child,
              attrs: {
                ...Struct.omit(child.attrs, ["style"]),
                class: "fixed inset-0 -z-2 select-none",
              },
            }
          : child,
      ),
    };
  });

  return KitDialog(h, {
    key: options.key,
    props: { open: options.open, disablePointerDismissal: true, finalFocus: options.returnFocus },
    onEmit: {
      RequestedOpen: () => undefined,
      RequestedClose: () => (options.dismissible === false ? undefined : options.onClose),
      Settled: () => undefined,
    },
    view: (p) =>
      h.div
        .class("contents")
        .children(
          p
            .portal(
              portal.class(
                "visible fixed inset-0 m-0 h-0 w-auto max-w-none max-h-none overflow-visible border-0 bg-transparent p-0 text-inherit",
              ),
            )
            ?.children(
              p.backdrop(
                part.class(
                  "fixed inset-0 select-none bg-(--scrim) data-closed:pointer-events-none",
                ),
              ),
              p
                .viewport(part.class("fixed inset-0 flex data-closed:pointer-events-none"))
                .children(
                  p
                    .popup(
                      part
                        .attr("aria-describedby", options.describedBy)
                        .class(
                          "scroll-pt-17 overflow-y-auto overscroll-contain border-line bg-surface text-ink shadow-2xl " +
                            position,
                        ),
                    )
                    .children(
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
                            .children(options.title),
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
                    ),
                ),
            ),
        ),
  });
}
