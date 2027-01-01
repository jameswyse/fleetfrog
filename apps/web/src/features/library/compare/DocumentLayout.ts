import type { Html } from "effect/ui/html";

export function DocumentLayout<M>(
  h: Html.H<M>,
  options: { readonly text: string; readonly formatted: string; readonly showFormatted: boolean },
) {
  return h.div
    .attrs({ role: "group", "aria-label": "Show documents as" })
    .class("flex flex-wrap rounded-md bg-fill-hover p-0.5")
    .children(
      [
        { label: "Text", href: options.text, current: !options.showFormatted },
        { label: "Formatted", href: options.formatted, current: options.showFormatted },
      ].map(({ label, href, current }) =>
        h.a
          .key(label)
          .attrs({ href, "aria-current": current ? "true" : undefined })
          .class(
            "inline-flex min-h-8 items-center rounded border border-transparent px-3 text-sm font-medium text-ink-muted hover:text-ink aria-[current]:border-line aria-[current]:bg-surface aria-[current]:text-accent-text aria-[current]:shadow-xs max-md:min-h-11",
          )
          .children(label),
      ),
    );
}
