import { Rows2, Rows4, type IconNode } from "lucide";

import { Icon } from "#/ui/Icon.ts";

import type { Html } from "effect/ui/html";

export const rowHeights = [
  { value: "regular", label: "Regular", icon: Rows2 },
  { value: "compact", label: "Compact", icon: Rows4 },
] as const;

export function LayoutButtons<M, Value extends string>(
  h: Html.H<M>,
  options: {
    readonly label: string;
    readonly choices: ReadonlyArray<{
      readonly value: Value;
      readonly label: string;
      readonly icon: IconNode;
    }>;
    readonly value: Value;
    readonly onChange: (value: Value) => M;
  },
) {
  return h.div
    .key("layout")
    .attrs({ role: "group", "aria-label": options.label })
    .class("flex shrink-0 rounded-md bg-fill-hover p-0.5 max-md:hidden")
    .children(
      options.choices.map(({ value, label, icon }) =>
        h.button
          .key(value)
          .attrs({
            type: "button",
            title: label,
            "aria-label": label,
            "aria-pressed": options.value === value ? "true" : "false",
          })
          .on("click", () => (options.value === value ? undefined : options.onChange(value)))
          .class(
            "grid h-8 w-9 place-items-center rounded border border-transparent text-ink-muted hover:text-ink aria-pressed:border-line aria-pressed:bg-surface aria-pressed:text-accent-text aria-pressed:shadow-xs pointer-coarse:size-11",
          )
          .children(Icon(h, icon)),
      ),
    );
}

export function RowHeightButtons<M, V extends { readonly compact: boolean }>(
  h: Html.H<M>,
  view: V,
  onApply: (view: V) => M,
) {
  return LayoutButtons(h, {
    label: "Row height",
    choices: rowHeights,
    value: view.compact ? "compact" : "regular",
    onChange: (height) => onApply({ ...view, compact: height === "compact" }),
  });
}
