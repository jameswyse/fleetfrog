import { isPlainClick } from "./plainClick.ts";

import type { Html } from "effect/ui/html";

const whole = new Intl.NumberFormat();

export function ViewSwitch<M>(
  h: Html.H<M>,
  {
    label,
    views,
  }: {
    readonly label: string;
    readonly views: ReadonlyArray<{
      readonly label: string;
      readonly count?: number;
      readonly isShown: boolean;
      readonly href: string;
      readonly onFollow?: M | undefined;
    }>;
  },
) {
  return h.nav
    .key("view")
    .attr("aria-label", label)
    .class("flex w-fit flex-wrap rounded-md bg-fill-hover p-0.5")
    .children(
      views.map((view) =>
        h.a
          .key(view.label)
          .attrs({ href: view.href, "aria-current": view.isShown ? "page" : undefined })
          .on(
            "click",
            (event) => (event.button === 0 && isPlainClick(event) ? view.onFollow : undefined),
            { preventDefault: true },
          )
          .class(
            "flex min-h-8 items-center rounded border border-transparent px-2 text-[0.8125rem] font-medium whitespace-nowrap text-ink-muted hover:text-ink aria-[current=page]:border-line aria-[current=page]:bg-surface aria-[current=page]:text-ink aria-[current=page]:shadow-xs sm:px-3",
          )
          .children(view.count ? `${view.label} ${whole.format(view.count)}` : view.label),
      ),
    );
}
