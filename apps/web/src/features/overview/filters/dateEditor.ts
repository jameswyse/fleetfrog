import { SessionPeriod } from "../../sessions/sessionDates.ts";
import { fieldNames, periodNames } from "./filterFields.ts";
import { firstChoice, Message } from "./filterMessages.ts";
import { lineButton, lineInput } from "./lineControls.ts";
import { shelf } from "./shelf.ts";

import type { Html } from "effect/ui/html";

import type { DatesField, FilterDates } from "./filterFields.ts";

export function dateEditor(h: Html.H<Message>, { id, dates: chosen }: DatesField) {
  const { period, from, to } = chosen;

  const change = (next: FilterDates) =>
    Message.Changed({ field: id, change: { kind: "dated", dates: next } });

  const bound = (
    label: string,
    value: string | undefined,
    limits: { readonly min?: string | undefined; readonly max?: string | undefined },
    onChange: (day: string | undefined) => Message,
  ) =>
    h.label
      .key(label)
      .class("flex shrink-0 items-center gap-1.5 ps-1.5 text-sm text-ink-muted")
      .children(
        label,
        h.input
          .attrs({ type: "date", min: limits.min, max: limits.max ?? "9999-12-31" })
          .class(lineInput + " px-2")
          .value(value ?? "")
          .on("change", (event) => onChange(event.value || undefined)),
      );

  return [
    shelf(h, {
      key: "dates",
      label: fieldNames[id].label,
      className: "flex-1",
      children: [
        ...SessionPeriod.literals.map((name, index) => {
          const button = h.button
            .key(name)
            .attrs({ type: "button", "aria-pressed": period === name ? "true" : "false" })
            .on("click", change(period === name ? {} : { period: name }))
            .class(lineButton)
            .children(periodNames[name]);

          return index === 0 ? button.ref(firstChoice) : button;
        }),
        bound("From", from, { max: to }, (day) => change({ from: day, to })),
        bound("To", to, { min: from }, (day) => change({ from, to: day })),
      ],
    }),
  ];
}
