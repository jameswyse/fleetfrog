import { Popover } from "effect/ui/kit";

import type { Renderer, View } from "effect/ui";
import type { Html } from "effect/ui/html";

export const menuItemClass =
  "flex w-full items-center gap-2.5 rounded px-3 py-2 text-start text-sm text-ink pointer-coarse:min-h-11 not-aria-disabled:hover:bg-surface-raised aria-disabled:cursor-not-allowed aria-disabled:opacity-60";

const menuPopup =
  "w-max max-w-[min(20rem,var(--available-width,100vw))] min-w-[min(16rem,var(--available-width,100vw))] overflow-y-auto overscroll-contain p-1";

export function Menu<M, R>(
  h: Html.H<M>,
  options: {
    key: string;
    label: string;
    open: boolean;
    initialFocus?: boolean;
    openOnHover?: boolean;
    triggerRef?: Renderer.Ref<HTMLButtonElement>;
    onOpenChange: (open: boolean) => M;
    align?: "start" | "end";
    trigger: View.Children<M, R>;
    triggerClass: string;
    popupClass?: string;
    content: View.Children<M, R>;
  },
) {
  const part = h.div.forward((node) => node.attr("style", undefined));

  return Popover(h, {
    key: options.key,
    props: {
      open: options.open,
      initialFocus: options.initialFocus,
      align: options.align ?? "end",
    },
    onEmit: {
      RequestedOpen: () => options.onOpenChange(true),
      RequestedClose: () => options.onOpenChange(false),
      Settled: () => undefined,
    },
    view: (p) =>
      h.div.class("contents").children(
        p
          .trigger({
            openOnHover: options.openOnHover,
            element: (options.triggerRef ? h.button.ref(options.triggerRef) : h.button)
              .class(options.triggerClass)
              .attr("aria-label", options.label),
          })
          .children(options.trigger),
        p
          .portal(
            part.class(
              "absolute top-0 right-auto bottom-auto left-0 m-0 h-0 w-auto max-w-none max-h-none overflow-visible border-0 bg-transparent p-0 text-inherit",
            ),
          )
          ?.children(
            p
              .positioner(
                part.class(
                  "absolute inset-auto m-0 [--available-width:100vw] [--available-height:100vh]",
                ),
              )
              .children(
                p
                  .popup(
                    part.class(
                      "max-h-(--available-height) rounded-lg border border-line bg-surface text-ink shadow-xl",
                      options.popupClass ?? menuPopup,
                    ),
                  )
                  .children(
                    p.title(h.h2.class("sr-only")).children(options.label),
                    options.content,
                  ),
              ),
          ),
      ),
  });
}
