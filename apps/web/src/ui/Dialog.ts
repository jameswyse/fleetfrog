import { Dialog as KitDialog } from "effect/ui/kit";
import { X } from "lucide";

import { Icon } from "./Icon.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

export function Dialog<M, R>(
  h: Html.H<M>,
  options: {
    key: string;
    title: string;
    open: boolean;
    onClose: M;
    dismissible?: boolean;
    placement?: "centre" | "side";
    content: View.Children<M, R>;
  },
) {
  const position =
    options.placement === "side"
      ? "ms-auto me-0 h-dvh max-h-dvh w-full max-w-2xl rounded-none border-s"
      : "m-auto max-h-[calc(100dvh-2rem)] w-[min(36rem,calc(100vw-2rem))] rounded-xl border";

  return KitDialog(h, {
    key: options.key,
    props: { open: options.open },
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
              h.div.class(
                "fixed inset-0 m-0 h-0 w-auto max-w-none max-h-none overflow-visible border-0 bg-transparent p-0 text-inherit",
              ),
            )
            ?.children(
              p.backdrop(h.div.class("fixed inset-0 bg-black/40")),
              p
                .viewport(h.div.class("fixed inset-0 flex"))
                .children(
                  p
                    .popup(
                      h.div.class(
                        "overflow-y-auto overscroll-contain border-line bg-surface text-ink shadow-2xl " +
                          position,
                      ),
                    )
                    .children(
                      h.div
                        .class(
                          "flex items-center justify-between gap-4 border-b border-line px-5 py-4",
                        )
                        .children(
                          p.title(h.h2.class("text-base font-semibold")).children(options.title),
                          options.dismissible !== false &&
                            p
                              .close(
                                h.button
                                  .attr("aria-label", "Close")
                                  .class(
                                    "grid size-9 place-items-center rounded-md text-ink-muted hover:bg-surface-raised hover:text-ink",
                                  ),
                              )
                              .children(Icon(h, X)),
                        ),
                      h.div.class("px-5 py-4").children(options.content),
                    ),
                ),
            ),
        ),
  });
}
