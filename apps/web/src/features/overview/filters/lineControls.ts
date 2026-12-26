import type { Html } from "effect/ui/html";

import type { FilterSymbol } from "./filterFields.ts";

export const lineButton =
  "inline-flex min-h-8.5 shrink-0 items-center gap-2 rounded-md border border-line bg-surface px-2.5 text-sm whitespace-nowrap max-md:min-h-11 not-aria-pressed:hover:bg-surface-raised aria-pressed:border-accent/50 aria-pressed:bg-accent-soft";

export const lineLink =
  "inline-flex min-h-8.5 shrink-0 items-center gap-1 rounded-md px-2 text-sm font-medium whitespace-nowrap text-accent-text hover:bg-surface-raised max-md:min-h-11";

export const lineInput =
  "h-8.5 rounded-md border border-line bg-surface text-sm text-ink max-md:h-11 aria-invalid:border-danger";

export const panelClass =
  "absolute inset-x-0 top-full z-10 mt-1 overflow-y-auto overscroll-contain rounded-xl border border-line bg-surface shadow-lg";

export const panelWhenNarrow =
  "max-xs:absolute max-xs:inset-x-0 max-xs:top-full max-xs:z-10 max-xs:ms-0 max-xs:mt-1 max-xs:rounded-xl max-xs:border max-xs:border-line max-xs:bg-surface max-xs:shadow-lg " +
  "max-xs:**:data-rail:max-h-[60dvh] max-xs:**:data-rail:overflow-y-auto max-xs:**:data-rail:flex-1 max-xs:**:data-rail:mask-none " +
  "max-xs:[&_[role=group]]:w-full max-xs:[&_[role=group]]:flex-col max-xs:[&_[role=group]]:items-stretch";

export const badge = <M>(h: Html.H<M>, count: number, className = "") =>
  h.span
    .key("badge")
    .class(
      "grid min-w-4.5 place-items-center rounded-full bg-accent px-1 text-xs leading-4.5 font-medium text-accent-ink tabular-nums " +
        className,
    )
    .children(String(count));

export const countText = <M>(h: Html.H<M>, count: number | null) =>
  count !== null &&
  h.span
    .key("count")
    .class("ms-auto font-normal text-ink-muted tabular-nums")
    .children(count.toLocaleString());

export const symbolText = <M>(h: Html.H<M>, symbol: FilterSymbol | undefined) =>
  symbol !== undefined &&
  h.span.key("symbol").attr("aria-hidden", "true").class(symbol.className).children(symbol.text);
