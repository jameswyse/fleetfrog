import { Popover } from "effect/ui/kit";

import type { Renderer, View } from "effect/ui";
import type { Html } from "effect/ui/html";

export const menuItemClass =
  "flex w-full items-center gap-2.5 rounded px-3 py-2 text-start text-sm text-ink not-aria-disabled:hover:bg-surface-raised aria-disabled:cursor-not-allowed aria-disabled:opacity-60";

export function Menu<M, R>(
  h: Html.H<M>,
  options: {
    key: string;
    label: string;
    open: boolean;
    initialFocus?: boolean;
    triggerRef?: Renderer.Ref<HTMLButtonElement>;
    onOpenChange: (open: boolean) => M;
    align?: "start" | "end";
    trigger: View.Children<M, R>;
    triggerClass: string;
    content: View.Children<M, R>;
  },
) {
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
            element: (options.triggerRef ? h.button.ref(options.triggerRef) : h.button)
              .class(options.triggerClass)
              .attr("aria-label", options.label),
          })
          .children(options.trigger),
        p
          .portal(
            h.div.class(
              "fixed inset-0 m-0 h-0 w-auto max-w-none max-h-none overflow-visible border-0 bg-transparent p-0 text-inherit",
            ),
          )
          ?.children(
            p
              .positioner(h.div.class("absolute"))
              .children(
                p
                  .popup(
                    h.div.class(
                      "max-h-(--available-height) w-max max-w-[min(20rem,var(--available-width,100vw))] min-w-64 overflow-y-auto overscroll-contain rounded-lg border border-line bg-surface p-1 text-ink shadow-xl",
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
