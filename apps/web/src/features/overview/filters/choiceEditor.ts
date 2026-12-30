import { Check } from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { SearchBox } from "#/ui/SearchBox.ts";

import { choiceLabel } from "./choiceLabel.ts";
import { fieldNames } from "./filterFields.ts";
import { fieldInput, firstChoice, Message, problemText } from "./filterMessages.ts";
import { leavesPanel } from "./leavesPanel.ts";
import { countText, lineButton, panelClass, listWhenNarrow, symbolText } from "./lineControls.ts";
import { shelf } from "./shelf.ts";

import type { Html } from "effect/ui/html";

import type { ChoicesField, FilterOption } from "./filterFields.ts";

const manyOptions = 8;

function choiceButton(
  h: Html.H<Message>,
  options: {
    readonly field: ChoicesField;
    readonly option: FilterOption;
    readonly className: string;
  },
) {
  const { field, option, className } = options;
  const { id, chosen, single } = field;
  const on = option.isDefault ? chosen.length === 0 : chosen.some(({ key }) => key === option.key);

  return h.button
    .key(`option-${option.key}`)
    .attrs({ type: "button", "aria-pressed": on ? "true" : "false" })
    .on("click", Message.Changed({ field: id, change: { kind: "chose", key: option.key } }))
    .class(className)
    .children(
      h.span
        .key("box")
        .attr("aria-hidden", "true")
        .class(
          "grid size-4 shrink-0 place-items-center border " +
            (single ? "rounded-full " : "rounded ") +
            (on ? "border-accent bg-accent text-accent-ink" : "border-ink-muted"),
        )
        .children(on && Icon(h, Check, "size-3")),
      symbolText(h, option.symbol),
      h.span
        .key("label")
        .attr("dir", "auto")
        .class("min-w-0 py-1 wrap-anywhere")
        .children(choiceLabel(h, option.key, option.label, option.picture)),
      countText(h, option.count),
    );
}

export const isLong = ({ finder, options }: ChoicesField) => finder || options.length > manyOptions;

function matching({ options, chosen }: ChoicesField, find: string) {
  const wanted = find.trim().toLowerCase();
  const matches = options.filter(({ label }) => label.toLowerCase().includes(wanted));

  return matches.length > 0
    ? { matches, listed: matches }
    : { matches, listed: options.filter(({ key }) => chosen.some((item) => item.key === key)) };
}

export function choiceEditor(h: Html.H<Message>, field: ChoicesField, find: string) {
  const { id, options, loading, problem } = field;
  const { label } = fieldNames[id];
  const finderShown = isLong(field);

  if (problem !== null && !finderShown) {
    return [
      h.p
        .key("problem")
        .ref(problemText)
        .attr("tabindex", "-1")
        .class("line-clamp-2 min-w-0 flex-1 text-sm leading-tight text-ink-muted")
        .children(problem),
    ];
  }

  if (!finderShown) {
    return [
      shelf(h, {
        key: "choices",
        label,
        className: `flex-1 ${listWhenNarrow}`,
        children: options.map((option, index) => {
          const button = choiceButton(h, {
            field,
            option,
            className: `${lineButton} max-xs:text-start max-xs:whitespace-normal`,
          });

          return index === 0 ? button.ref(firstChoice) : button;
        }),
      }),
    ];
  }

  const { matches, listed } = matching(field, find);
  const [first] = matches;
  const finder = `Find a ${label.toLowerCase()}`;

  return [
    SearchBox(h, {
      inputRef: fieldInput,
      label: finder,
      placeholder: finder,
      value: find,
      shortcut: false,
      className: "min-w-0 flex-1 text-sm md:max-w-80",
      onSearch: (value) => Message.Found({ find: value }),
      onClear: Message.ClearedFind(),
      onEnter: () =>
        find.trim() !== "" && first !== undefined
          ? Message.Changed({ field: id, change: { kind: "chose", key: first.key } })
          : undefined,
      onEscape: Message.Closed(),
    }),
    h.div
      .key("panel")
      .class(panelClass + " max-h-[min(20rem,50dvh)] p-1.5")
      .onMount(leavesPanel)
      .children(
        h.p
          .key("none")
          .attr("role", "status")
          .class("px-2 py-2.5 text-sm text-ink-muted empty:hidden")
          .children(loading ? "Loading…" : (problem ?? (matches.length === 0 && "No matches."))),
        h.div
          .key("options")
          .attrs({ role: "group", "aria-label": label })
          .class("grid grid-cols-[repeat(auto-fill,minmax(min(15rem,100%),1fr))] gap-0.5")
          .children(
            listed.map((option) =>
              choiceButton(h, {
                field,
                option,
                className:
                  "flex min-h-9 min-w-0 items-center gap-2 rounded-md px-2 text-start text-sm max-md:min-h-11 not-aria-pressed:hover:bg-surface-raised aria-pressed:bg-accent-soft",
              }),
            ),
          ),
      ),
  ];
}
