import { Effect, Schema, Stream } from "effect";
import { Component, Mount } from "effect/ui";

import type { Html } from "effect/ui/html";

const highestShown = 99;

export const centreCurrent = Mount.make(
  "CentreCurrentTab",
  { args: { current: Schema.String } },
  (list: HTMLElement, _args, changes) =>
    changes.pipe(
      Stream.runForEach(() =>
        Effect.sync(() => {
          const tab = list.querySelector("[aria-current]")?.getBoundingClientRect();
          const area = list.getBoundingClientRect();

          if (tab) {
            list.scrollLeft += tab.left - area.left - (area.width - tab.width) / 2;
          }
        }),
      ),
      Effect.as(Component.noop),
    ),
);

export interface PageTab {
  readonly label: string;
  readonly href: string;
  readonly current: boolean;
  readonly total?: number | null;
}

function totalLabel<M>(h: Html.H<M>, total: number | null) {
  return h.span
    .class(
      "min-w-7 rounded-md bg-fill-hover px-1.5 py-0.5 text-center text-xs font-semibold text-ink tabular-nums empty:invisible",
    )
    .children(total ? (total > highestShown ? `${highestShown}+` : String(total)) : null);
}

export function PageTabs<M>(
  h: Html.H<M>,
  {
    label: name,
    tabs,
    onChooseCurrent,
  }: {
    readonly label: string;
    readonly tabs: ReadonlyArray<PageTab>;
    readonly onChooseCurrent?: M;
  },
) {
  return h.nav
    .attr("aria-label", name)
    .class("fades-at-ends relative -mx-3 -mb-px flex gap-1 overflow-x-auto overscroll-x-contain")
    .onMount(centreCurrent({ current: tabs.find(({ current }) => current)?.label ?? "" }))
    .children(
      tabs.map(({ label, href, current, total }) =>
        h.a
          .key(label)
          .attrs({ href, "aria-current": current ? "page" : undefined })
          .class(
            "relative inline-flex min-h-11 shrink-0 items-center gap-2 rounded-t-md px-3 font-medium whitespace-nowrap text-ink-muted hover:bg-fill hover:text-ink focus-visible:-outline-offset-2 aria-[current]:text-ink aria-[current]:after:absolute aria-[current]:after:inset-x-3 aria-[current]:after:bottom-0 aria-[current]:after:h-0.5 aria-[current]:after:bg-accent",
          )
          .on("click", ({ ctrl, meta, shift, alt }) =>
            current && !ctrl && !meta && !shift && !alt ? onChooseCurrent : undefined,
          )
          .children(label, total !== undefined && totalLabel(h, total)),
      ),
    );
}
