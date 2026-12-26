import { fieldNames } from "./filterFields.ts";
import { Message } from "./filterMessages.ts";
import { countText, symbolText } from "./lineControls.ts";

import type { Html } from "effect/ui/html";

import type { ChoicesField, FilterSymbol } from "./filterFields.ts";

export function shortcutButtons(h: Html.H<Message>, field: ChoicesField) {
  const { id, options, chosen, shortcuts } = field;
  const [current] = chosen;

  const shortcut = (
    key: string,
    label: string,
    count: number | null,
    {
      on,
      target,
      symbol,
    }: {
      readonly on: boolean;
      readonly target: string | undefined;
      readonly symbol?: FilterSymbol | undefined;
    },
  ) =>
    h.button
      .key(key)
      .attrs({
        type: "button",
        "aria-pressed": on ? "true" : "false",
        title: symbol && label,
      })
      .on("click", () =>
        target === undefined
          ? undefined
          : Message.Changed({ field: id, change: { kind: "chose", key: target } }),
      )
      .class(
        "inline-flex min-h-9 items-center gap-2 rounded-md border border-transparent px-3 text-sm font-medium whitespace-nowrap hover:bg-surface-raised aria-pressed:border-accent/50 aria-pressed:bg-accent-soft aria-pressed:text-accent-text",
      )
      .children(
        symbolText(h, symbol),
        symbol === undefined ? label : h.span.class("@max-[56rem]:sr-only").children(label),
        countText(h, count),
      );

  return h.div
    .attrs({ role: "group", "aria-label": fieldNames[id].label, "data-measure": "" })
    .class("flex w-max gap-0.5")
    .children(
      shortcut("all", "All", shortcuts?.allCount ?? null, {
        on: current === undefined,
        target: current?.key,
      }),
      options.map(({ key, label, count, symbol }) =>
        shortcut(`option-${key}`, label, count, {
          on: current?.key === key,
          target: current?.key === key ? undefined : key,
          symbol,
        }),
      ),
    );
}
