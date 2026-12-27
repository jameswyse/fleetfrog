import { Effect, Schema, Stream } from "effect";
import { Component, Mount } from "effect/ui";

import { isPlainClick } from "./plainClick.ts";

import type { Html } from "effect/ui/html";

const highestShown = 99;

const showFocused = ({ target }: FocusEvent) => {
  if (target instanceof HTMLElement && target.matches(":focus-visible")) {
    target.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
};

function centerTab(list: HTMLElement, target = list.querySelector("[aria-current]")) {
  const tab = target?.getBoundingClientRect();

  if (tab) {
    const area = list.getBoundingClientRect();

    list.scrollLeft += tab.left - area.left - (area.width - tab.width) / 2;
  }
}

export const keepTabInView = Mount.make(
  "KeepTabInView",
  { args: { current: Schema.String } },
  (list: HTMLElement, _args, changes) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const observer = new ResizeObserver(() =>
          centerTab(list, list.querySelector(":focus-visible") ?? undefined),
        );

        observer.observe(list);
        list.addEventListener("focusin", showFocused);

        return observer;
      }),
      (observer) =>
        Effect.sync(() => {
          observer.disconnect();
          list.removeEventListener("focusin", showFocused);
        }),
    ).pipe(
      Effect.andThen(Stream.runForEach(changes, () => Effect.sync(() => centerTab(list)))),
      Effect.as(Component.noop),
    ),
);

interface PageTab {
  readonly label: string;
  readonly href: string;
  readonly current: boolean;
  readonly total?: number | null;
}

function totalLabel<M>(h: Html.H<M>, total: number | null) {
  return h.span
    .class(
      "min-w-6 rounded-md px-1.5 py-0.5 text-center text-xs tabular-nums empty:invisible " +
        (total ? "bg-fill-hover font-semibold text-ink" : "bg-fill font-medium text-ink-muted"),
    )
    .children(total !== null && (total > highestShown ? `${highestShown}+` : String(total)));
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
    .onMount(keepTabInView({ current: tabs.find(({ current }) => current)?.label ?? "" }))
    .children(
      tabs.map(({ label, href, current, total }) =>
        h.a
          .key(label)
          .attrs({ href, "aria-current": current ? "page" : undefined })
          .class(
            "relative inline-flex min-h-11 shrink-0 items-center gap-2 rounded-t-md px-3 font-medium whitespace-nowrap text-ink-muted hover:bg-fill hover:text-ink focus-visible:-outline-offset-2 aria-[current]:text-ink aria-[current]:after:absolute aria-[current]:after:inset-x-3 aria-[current]:after:bottom-0 aria-[current]:after:h-0.5 aria-[current]:after:bg-accent",
          )
          .on("click", (event) => (current && isPlainClick(event) ? onChooseCurrent : undefined), {
            preventDefault: true,
          })
          .children(label, total !== undefined && totalLabel(h, total)),
      ),
    );
}
