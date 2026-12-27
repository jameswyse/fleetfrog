import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

type Child<M> = View.Children<M, never>[number];

export const code = "font-mono text-[0.8125rem]";

export function listRow<M>(
  h: Html.H<M>,
  { name, note, isNew = false }: { name: Child<M>; note: string; isNew?: boolean },
) {
  return h.li
    .class("flex flex-wrap items-baseline gap-x-2 py-1")
    .children(
      name,
      isNew &&
        h.span
          .class("shrink-0 rounded bg-changes-soft px-1.5 text-xs font-medium text-changes")
          .children("New"),
      h.span.class("text-xs text-ink-muted").children(note),
    );
}

export function scrollingList<M>(
  h: Html.H<M>,
  label: string,
  revision: string,
  content: ReadonlyArray<Child<M>>,
) {
  return h.div
    .key(`${label} ${revision}`)
    .class(
      "rounded-md border border-line outline-offset-2 has-focus-visible:outline-2 has-focus-visible:outline-accent",
    )
    .children(
      h.div
        .attrs({ role: "region", "aria-label": label, tabindex: "0" })
        .class(
          "fades-above-and-below max-h-58 overflow-auto overscroll-contain rounded-md px-3 py-1.5 outline-none",
        )
        .children(...content),
    );
}
