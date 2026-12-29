import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

const tones = {
  changes: { header: "bg-changes-soft", icon: "bg-changes text-surface" },
  sync: { header: "bg-sync-soft", icon: "bg-sync text-surface" },
  danger: { header: "bg-danger-soft", icon: "bg-danger text-surface" },
  neutral: { header: "section-heading", icon: "bg-ink-muted text-surface" },
} as const;

type SectionTone = keyof typeof tones;

export function PanelSection<M, R = never>(
  h: Html.H<M>,
  {
    title,
    icon,
    tone,
    count,
    children,
  }: {
    readonly title: string;
    readonly icon: View.Content<M>;
    readonly tone: SectionTone;
    readonly count?: number | string;
    readonly children: View.Children<M, R>;
  },
) {
  return h.section
    .class("overflow-hidden rounded-xl border border-line bg-surface")
    .children(
      h.h3
        .class(
          `flex flex-wrap items-center gap-2.5 px-3 py-2 text-sm font-semibold ${tones[tone].header}`,
        )
        .children(
          h.span
            .attr("aria-hidden", "true")
            .class(
              `grid size-6 shrink-0 max-xs:hidden place-items-center rounded-md ${tones[tone].icon}`,
            )
            .children(icon),
          h.span.class("flex-auto wrap-anywhere").children(title),
          count !== undefined &&
            h.span
              .class("rounded-full bg-surface/80 px-2 text-xs font-medium tabular-nums")
              .children(String(count)),
        ),
      h.div.class("border-t border-line px-3 py-3").children(children),
    );
}

export function Facts<M, R = never>(
  h: Html.H<M>,
  { children }: { readonly children: View.Children<M, R> },
) {
  return h.dl
    .class("grid grid-cols-[6.5rem_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-sm max-xs:grid-cols-1")
    .children(children);
}

export function Fact<M, R = never>(
  h: Html.H<M>,
  { term, children }: { readonly term: string; readonly children: View.Children<M, R> },
) {
  return [
    h.dt.class("text-ink-muted").children(term),
    h.dd.class("min-w-0 break-words").children(children),
  ];
}
