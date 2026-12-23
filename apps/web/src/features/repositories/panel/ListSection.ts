import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

export const sectionTitleClass = "text-xs font-semibold tracking-wide text-ink-muted uppercase";

export const shortListInCard = { listClassName: "", footerClassName: "mb-1.5 px-2" } as const;

export function CountPill<M>(h: Html.H<M>, { count }: { readonly count: number }) {
  return h.span
    .class("rounded-full bg-chip px-1.5 text-xs font-medium text-ink-muted tabular-nums")
    .children(String(count));
}

export function ListCard<M, R = never>(
  h: Html.H<M>,
  { children }: { readonly children: View.Children<M, R> },
) {
  return h.div.class("rounded-xl border border-line bg-surface p-1").children(children);
}

export function ListSection<M, R = never>(
  h: Html.H<M>,
  {
    title,
    count,
    action,
    children,
  }: {
    readonly title: string;
    readonly count?: number;
    readonly action?: View.Input<M, R>;
    readonly children: View.Children<M, R>;
  },
) {
  return h.section
    .attr("aria-label", title)
    .children(
      h.div
        .class("mb-1.5 flex min-h-7 items-center gap-2 px-1.5")
        .children(
          h.h3.class(sectionTitleClass).children(title),
          count !== undefined && CountPill(h, { count }),
          h.span.class("flex-1"),
          action,
        ),
      ListCard(h, { children }),
    );
}
