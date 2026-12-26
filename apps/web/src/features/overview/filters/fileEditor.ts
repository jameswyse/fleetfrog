import { Check } from "lucide";

import { Icon } from "#/ui/Icon.ts";

import { fieldNames } from "./filterFields.ts";
import { fieldInput, Message } from "./filterMessages.ts";
import { lineButton, lineInput, panelClass } from "./lineControls.ts";

import type { Html } from "effect/ui/html";

import type { FileField } from "./filterFields.ts";

const errorId = "filter-path-error";

export function fileEditor(
  h: Html.H<Message>,
  { id, path }: FileField,
  typed: { readonly path: string | null; readonly refused: boolean },
) {
  const value = typed.path ?? path ?? "";

  return [
    h.form
      .key("file")
      .attr("novalidate", "")
      .class("flex min-w-0 flex-1 items-center gap-1.5 md:max-w-lg")
      .on("submit", Message.EnteredPath({ field: id, path: value }))
      .children(
        h.input
          .ref(fieldInput)
          .attrs({
            type: "text",
            "aria-label": fieldNames[id].label,
            placeholder: "src/index.ts",
            autocomplete: "off",
            autocapitalize: "off",
            spellcheck: "false",
            "aria-invalid": typed.refused ? "true" : undefined,
            "aria-describedby": typed.refused ? errorId : undefined,
          })
          .class(lineInput + " min-w-0 flex-1 px-2.5 max-xs:px-1.5")
          .value(value)
          .on("input", (event) => Message.TypedPath({ path: event.value })),
        h.button
          .attr("type", "submit")
          .class(lineButton + " font-medium")
          .children(
            Icon(h, Check, "hidden max-xs:block"),
            h.span.class("max-xs:sr-only").children("Apply"),
          ),
      ),
    h.p
      .key("error")
      .attrs({ id: errorId, role: "alert" })
      .class(panelClass + " px-3 py-2.5 text-sm text-danger empty:hidden")
      .children(typed.refused && "Enter a file name, or a path that ends with one."),
  ];
}
