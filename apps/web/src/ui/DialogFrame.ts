import { Struct } from "effect";
import { View } from "effect/ui";
import { Dialog as KitDialog } from "effect/ui/kit";

import type { Html } from "effect/ui/html";

type Parts<M> = Parameters<Parameters<typeof KitDialog<M>>[1]["view"]>[0];

export function DialogFrame<M, R>(
  h: Html.H<M>,
  options: {
    key: string;
    open: boolean;
    onClose: M | undefined;
    closesOnPressOutside: boolean;
    modal?: boolean;
    trigger?: ((parts: Parts<M>) => View.Content<M, R>) | undefined;
    returnFocus?: boolean | undefined;
    describedBy?: string | undefined;
    className: string;
    backdropClass?: string;
    popupAttrs?: Readonly<Record<string, string>>;
    content: (parts: Parts<M>) => View.Children<M, R>;
  },
) {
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
    props: {
      open: options.open,
      modal: options.modal ?? true,
      disablePointerDismissal: !options.closesOnPressOutside,
      finalFocus: options.returnFocus,
    },
    onEmit: {
      RequestedOpen: () => undefined,
      RequestedClose: () => options.onClose,
      Settled: () => undefined,
    },
    view: (p) =>
      h.div
        .class("contents")
        .children(
          options.trigger?.(p),
          p
            .portal(
              portal.class(
                "visible fixed inset-0 m-0 h-0 w-auto max-w-none max-h-none overflow-visible border-0 bg-transparent p-0 text-inherit",
              ),
            )
            ?.children(
              p.backdrop(
                part.class(
                  `fixed inset-0 select-none data-closed:pointer-events-none ${options.backdropClass ?? "bg-(--scrim)"}`,
                ),
              ),
              p
                .viewport(
                  part.class(
                    "fixed inset-0 flex data-closed:pointer-events-none",
                    options.modal === false && "pointer-events-none",
                  ),
                )
                .children(
                  p
                    .popup(
                      part
                        .attrs({ ...options.popupAttrs, "aria-describedby": options.describedBy })
                        .class("border-line bg-surface text-ink shadow-2xl " + options.className),
                    )
                    .children(options.content(p)),
                ),
            ),
        ),
  });
}
