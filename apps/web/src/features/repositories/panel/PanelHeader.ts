import { Effect, Schema } from "effect";
import { Component, Mount, type View } from "effect/ui";
import { X } from "lucide";

import { Icon } from "#/ui/Icon.ts";

import type { Html } from "effect/ui/html";

export const headingId = "repository-panel-heading";

export const focusPanel = Mount.make(
  "FocusPanel",
  { args: { target: Schema.Literals(["Heading", "Cloning"]) } },
  (node: HTMLElement, { target }) =>
    Effect.sync(() => {
      const doc = node.ownerDocument;
      const panel = node.closest("aside");
      const coversPage = panel !== null && getComputedStyle(panel).position === "fixed";

      if (
        doc.activeElement === null ||
        doc.activeElement === doc.body ||
        (target === "Heading" && coversPage)
      ) {
        node.focus();
      }

      return Component.noop;
    }),
);

export function PanelHeader<M, R = never>(
  h: Html.H<M>,
  {
    title,
    subtitle,
    actions,
    tabs,
    onClose,
    focusKey,
    page,
  }: {
    title: View.Input<M, R>;
    subtitle?: View.Input<M, R>;
    actions?: View.Input<M, R>;
    tabs?: View.Input<M, R>;
    onClose?: M;
    focusKey?: string;
    page?: boolean;
  },
) {
  const heading = (page ? h.h1 : h.h2)
    .attrs({ id: headingId, tabindex: "-1" })
    .class(
      "flex min-w-0 items-center gap-1.5 text-base font-semibold outline-none max-xs:flex-wrap",
    );

  return h.div
    .class(
      page
        ? "mb-4 border-b border-line px-4 pt-4 sm:px-8 max-md:pt-1 max-md:[&_button]:min-h-11 max-md:[&_button]:min-w-11"
        : `sticky top-0 z-10 mb-4 max-xs:static border-b border-line bg-surface px-5 max-xs:px-3 pt-3 ${tabs === undefined ? "pb-3" : ""}`,
      page && tabs === undefined && "pb-4",
    )
    .children(
      h.div
        .class("flex items-center gap-2 max-xs:flex-wrap", page && "max-md:items-start")
        .children(
          h.div
            .class(
              "min-w-0 flex-1",
              actions === undefined ? "max-xs:flex-auto" : "max-xs:basis-full",
            )
            .children(
              (focusKey === undefined
                ? heading
                : heading.key(focusKey).onMount(focusPanel({ target: "Heading" }))
              ).children(title),
              subtitle !== undefined &&
                h.div
                  .class("mt-0.5 text-sm text-ink-muted", page ? "md:truncate" : "truncate")
                  .children(subtitle),
            ),
          actions,
          onClose !== undefined &&
            h.button
              .attrs({ type: "button", "aria-label": "Close" })
              .on("click", onClose)
              .class(
                "-me-2 grid size-10 max-md:size-11 shrink-0 place-items-center rounded-md text-ink-muted hover:bg-surface-raised hover:text-ink pointer-coarse:size-11",
              )
              .children(Icon(h, X)),
        ),
      tabs !== undefined && h.div.class("mt-2", page && "max-md:mt-0").children(tabs),
    );
}
