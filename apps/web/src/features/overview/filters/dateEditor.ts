import { Button } from "#/ui/Button.ts";

import { customLabel, fieldNames, periodNames } from "./filterFields.ts";
import { customButton, fieldInput, firstChoice, lastDayInput, Message } from "./filterMessages.ts";
import { leavesPanel } from "./leavesPanel.ts";
import { lineButton, lineInput, panelClass } from "./lineControls.ts";
import { shelf } from "./shelf.ts";

import type { Html } from "effect/ui/html";

import type { DatesField } from "./filterFields.ts";
import type { DateDraft } from "./filterMessages.ts";

const errorId = "filter-dates-error";

const shortPeriodNames = {
  today: "Today",
  week: "7d",
  month: "30d",
  quarter: "90d",
} satisfies Record<keyof typeof periodNames, string>;

const periodButton =
  "inline-flex min-h-7.5 shrink-0 items-center justify-center rounded-sm border border-transparent px-2 text-sm font-medium whitespace-nowrap tabular-nums max-md:min-h-11 max-md:flex-auto lg:px-3 not-aria-pressed:hover:bg-surface-raised aria-pressed:border-accent/50 aria-pressed:bg-accent-soft aria-pressed:text-accent-text";

function dateButtons(
  h: Html.H<Message>,
  field: DatesField,
  { draft, short }: { readonly draft: DateDraft | null; readonly short: boolean },
) {
  const { id, periods, dates, bounds } = field;
  const days = customLabel(dates);

  const presets = periods.map((name, index) => {
    const on = dates.period === name;
    const label = short ? shortPeriodNames[name] : periodNames[name];

    const button = h.button
      .key(name)
      .attrs({
        type: "button",
        "aria-pressed": on ? "true" : "false",
        "aria-label": label === periodNames[name] ? undefined : `${label}, ${periodNames[name]}`,
      })
      .on(
        "click",
        Message.Changed({
          field: id,
          change: { kind: "dated", dates: on && bounds === null ? {} : { period: name } },
        }),
      )
      .class(short ? periodButton : lineButton)
      .children(label);

    return index === 0 && !short ? button.ref(firstChoice) : button;
  });

  const custom = h.button
    .key("custom")
    .ref(customButton)
    .attrs({
      type: "button",
      "aria-pressed": days === null ? "false" : "true",
      "aria-expanded": draft?.field === id ? "true" : "false",
      "aria-label": days === null ? undefined : `${days}, custom dates`,
      title: days ?? undefined,
    })
    .on("click", Message.ToggledDates({ field: id }))
    .class(
      (short ? `${periodButton} min-w-0 shrink! max-xs:basis-full` : lineButton) +
        " aria-expanded:border-line aria-expanded:bg-surface-raised",
    )
    .children(h.span.class("min-w-0 truncate").children(days ?? "Custom"));

  return [...presets, custom];
}

export function periodPicker(h: Html.H<Message>, field: DatesField, draft: DateDraft | null) {
  return h.div
    .key("period")
    .attrs({ role: "group", "aria-label": fieldNames[field.id].label })
    .class(
      "flex min-w-0 gap-0.5 rounded-md border border-line bg-surface p-0.5 max-md:flex-1 max-md:flex-wrap",
    )
    .children(dateButtons(h, field, { draft, short: true }));
}

export function dateEditor(h: Html.H<Message>, field: DatesField, draft: DateDraft | null) {
  return [
    shelf(h, {
      key: "dates",
      label: fieldNames[field.id].label,
      className: "flex-1",
      children: dateButtons(h, field, { draft, short: false }),
    }),
  ];
}

export function dateRangeForm(
  h: Html.H<Message>,
  {
    draft: { from, to },
    bounds,
    refused,
  }: {
    readonly draft: DateDraft;
    readonly bounds: DatesField["bounds"];
    readonly refused: boolean;
  },
) {
  const day = (label: string, value: string, end: "from" | "to") =>
    h.label
      .key(end)
      .class(
        "grid min-w-0 flex-1 basis-32 max-xs:basis-full gap-1 text-[0.8125rem] text-ink-muted md:w-42 md:flex-none",
      )
      .children(
        label,
        h.input
          .ref(end === "from" ? fieldInput : lastDayInput)
          .attrs({
            type: "date",
            min: bounds?.first,
            max: bounds?.last ?? "9999-12-31",
            required: bounds === null ? undefined : "",
            "aria-invalid": refused && end === "to" ? "true" : undefined,
            "aria-describedby": refused && end === "to" ? errorId : undefined,
          })
          .class(lineInput + " w-full min-w-0 px-2 max-xs:px-1")
          .value(value)
          .on("change", (event) => Message.TypedDay({ end, day: event.value })),
      );

  return h.form
    .key("range")
    .attr("aria-label", "Custom dates")
    .class(panelClass + " flex flex-wrap items-end gap-3 p-3 max-xs:p-1.5 md:end-auto md:w-fit")
    .onMount(leavesPanel)
    .on("submit", Message.AppliedDates())
    .children(
      day("From", from, "from"),
      day("To", to, "to"),
      h.div
        .key("actions")
        .class("ms-auto flex flex-wrap justify-end gap-2")
        .children(
          Button(h, {
            tone: "quiet",
            className: "max-md:min-h-11",
            onPress: Message.LeftDates(),
          }).children("Cancel"),
          Button(h, { tone: "primary", type: "submit", className: "max-md:min-h-11" }).children(
            "Apply",
          ),
        ),
      h.p
        .key("error")
        .attrs({ id: errorId, role: "alert" })
        .class("w-0 min-w-full text-sm text-danger empty:hidden")
        .children(refused && "Choose an end date on or after the start."),
    );
}
