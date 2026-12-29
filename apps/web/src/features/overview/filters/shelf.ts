import { ChevronLeft, ChevronRight } from "lucide";

import { Icon } from "#/ui/Icon.ts";

import { watchShelf } from "./watchShelf.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

const arrow =
  "absolute inset-y-0 z-1 hidden w-7 cursor-pointer place-items-center bg-canvas text-ink-muted hover:text-ink pointer-coarse:hidden! max-md:hidden! rtl:-scale-x-100 ";

export function shelf<M>(
  h: Html.H<M>,
  {
    key,
    label,
    className = "",
    children,
  }: {
    readonly key: string;
    readonly label: string;
    readonly className?: string;
    readonly children: View.Children<M, never>;
  },
) {
  const slide = (towards: "before" | "after", name: string, shown: string) =>
    h.button
      .key(towards)
      .attrs({ type: "button", tabindex: "-1", "aria-label": name, "data-slide": towards })
      .class(arrow + shown)
      .children(Icon(h, towards === "before" ? ChevronLeft : ChevronRight));

  return h.div
    .key(key)
    .class("group/shelf relative -ms-1 flex min-w-0 items-center " + className)
    .onMount(watchShelf({}))
    .children(
      slide("before", "Scroll back", "start-0 group-data-before/shelf:grid"),
      h.div
        .key("rail")
        .attr("data-rail", "")
        .class(
          "fades-at-ends min-w-0 scroll-px-8 overflow-x-auto max-md:mask-none max-md:overflow-visible",
        )
        .children(
          h.div
            .attrs({ role: "group", "aria-label": label })
            .class("flex w-max items-center gap-1.5 p-1 max-md:w-auto max-md:flex-wrap")
            .children(children),
        ),
      slide("after", "Scroll forward", "end-0 group-data-after/shelf:grid"),
    );
}
