import { fieldNames } from "./filterFields.ts";
import { Message } from "./filterMessages.ts";
import { countText, symbolText } from "./lineControls.ts";

import type { Html } from "effect/ui/html";

import type { ChoicesField, FilterSymbol } from "./filterFields.ts";

export function shortcutButton<M>(
  h: Html.H<M>,
  options: {
    readonly key: string;
    readonly label: string;
    readonly count: number | null;
    readonly on: boolean;
    readonly onPress: M | undefined;
    readonly symbol?: FilterSymbol | undefined;
    readonly compact?: boolean;
  },
) {
  const { key, label, count, on, onPress, symbol, compact } = options;

  return h.button
    .key(key)
    .attrs({
      type: "button",
      "aria-pressed": on ? "true" : "false",
      title: symbol && label,
    })
    .on("click", () => onPress)
    .class(
      "inline-flex min-h-9 items-center rounded-md border border-transparent text-sm font-medium whitespace-nowrap hover:bg-surface-raised aria-pressed:border-accent/50 aria-pressed:bg-accent-soft aria-pressed:text-accent-text",
      compact ? "gap-1 px-1.5 @sm:gap-2 @sm:px-3 max-md:min-h-11" : "gap-2 px-3",
    )
    .children(
      symbolText(h, symbol),
      symbol === undefined ? label : h.span.class("@max-[36rem]/lead:sr-only").children(label),
      countText(h, count),
    );
}

export function shortcutButtons(
  h: Html.H<Message>,
  { field, temporary }: { readonly field: ChoicesField; readonly temporary: boolean },
) {
  const { id, options, chosen, shortcuts } = field;
  const [current] = chosen;
  const choice = (key: string) => ({ field: id, change: { kind: "chose" as const, key } });
  const clear = temporary ? Message.Removed : Message.Changed;

  return h.div
    .attrs({ role: "group", "aria-label": fieldNames[id].label, "data-measure": "" })
    .class("flex w-max gap-0.5")
    .children(
      shortcutButton(h, {
        key: "all",
        label: "All",
        count: shortcuts?.allCount ?? null,
        on: current === undefined,
        onPress: current && clear(choice(current.key)),
      }),
      options.map(({ key, label, count, symbol }) =>
        shortcutButton(h, {
          key: "option-" + key,
          label,
          count,
          symbol,
          on: current?.key === key,
          onPress: current?.key === key ? undefined : Message.Changed(choice(key)),
        }),
      ),
    );
}
