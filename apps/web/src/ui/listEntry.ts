import { Button } from "#/ui/Button.ts";

import type { Html } from "effect/ui/html";

export function listEntry<M>(
  h: Html.H<M>,
  options: {
    id: string;
    label: string;
    placeholder: string;
    draft: string;
    problem: string | null;
    input: Html.H<M>["input"];
    onInput: (value: string) => M;
    onSubmit: M;
    saving: boolean;
  },
) {
  const { id, problem } = options;

  return h.form
    .attr("novalidate", "")
    .on("submit", options.onSubmit)
    .class("border-t border-line px-3 py-2")
    .children(
      h.div.class("flex items-center gap-2 max-xs:flex-col max-xs:items-stretch").children(
        h.label.attr("for", id).class("sr-only").children(options.label),
        options.input
          .attrs({
            id,
            placeholder: options.placeholder,
            autocomplete: "off",
            autocapitalize: "off",
            spellcheck: "false",
            "aria-invalid": problem === null ? undefined : "true",
            "aria-describedby": problem === null ? undefined : id + "-error",
          })
          .class(
            "min-h-9 min-w-0 flex-1 rounded-md border border-line bg-canvas px-2.5 font-mono text-[0.8125rem] aria-invalid:border-danger",
          )
          .value(options.draft)
          .on("input", ({ value }) => options.onInput(value)),
        Button(h, { type: "submit", disabled: options.saving }).children("Add"),
      ),
      problem !== null &&
        h.p
          .attr("id", id + "-error")
          .class("mt-1.5 text-sm text-danger")
          .children(problem),
    );
}
