import { X } from "lucide";

import { Icon } from "#/ui/Icon.ts";

import { PathText } from "../../repositories/panel/PathText.ts";
import { choiceLabel } from "./choiceLabel.ts";
import { fieldNames } from "./filterFields.ts";
import { Message } from "./filterMessages.ts";

import type { Html } from "effect/ui/html";

import type { ActiveFilter } from "./filterFields.ts";

export function filterChip(
  h: Html.H<Message>,
  { key, field, label, picture, name, editable, removal }: ActiveFilter,
) {
  const { icon, label: kind } = fieldNames[field];

  const text = [
    picture === undefined && Icon(h, icon, "size-3.5"),
    h.span
      .key("label")
      .attrs({ dir: "auto", title: name })
      .class(
        "min-w-0",
        field === "folder" ? "max-h-24 overflow-y-auto py-1 leading-4 wrap-anywhere" : "truncate",
      )
      .children(field === "folder" ? PathText(h, label) : choiceLabel(h, key, label, picture)),
  ];

  const part = "flex min-w-0 items-center gap-1.5 ps-2 pe-1";

  return h.span
    .key(key)
    .class(
      "flex min-h-8.5 max-w-64 shrink-0 items-stretch rounded-md border border-accent/50 bg-accent-soft text-[0.8125rem] text-accent-text max-md:max-w-full",
    )
    .children(
      editable
        ? h.button
            .key("edit")
            .attrs({
              type: "button",
              "aria-label": `${label}, change ${kind.toLowerCase()} filter`,
            })
            .on("click", Message.OpenedField({ field }))
            .class(
              part +
                " max-md:min-h-11 max-md:min-w-11 rounded-s-md underline-offset-2 hover:underline",
            )
            .children(text)
        : h.span.key("name").class(part).children(text),
      h.button
        .key("remove")
        .attrs({
          type: "button",
          "aria-label": `Remove filter: ${editable ? `${name}, ${kind.toLowerCase()}` : name}`,
        })
        .on("click", Message.Removed({ field, change: removal }))
        .class(
          "grid w-7 shrink-0 place-items-center rounded-e-md hover:bg-accent/15 max-md:w-11 max-md:min-h-11",
        )
        .children(Icon(h, X, "size-3.5")),
    );
}
