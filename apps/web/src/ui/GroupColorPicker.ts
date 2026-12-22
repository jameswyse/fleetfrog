import { Check } from "lucide";

import { groupColors, type GroupColor } from "@fleetfrog/protocol/domain/groupColor";

import { Icon } from "./Icon.ts";

import type { Html } from "effect/ui/html";

export function GroupColorPicker<M>(
  h: Html.H<M>,
  options: {
    legend: string;
    value: GroupColor | null;
    disabled: boolean;
    onChoose: (color: GroupColor | null) => M;
  },
) {
  return h.fieldset.children(
    h.legend.class("mb-2 font-medium").children(options.legend),
    h.div.class("flex flex-wrap gap-1").children(
      [null, ...groupColors].map((color) =>
        h.label
          .key(color ?? "none")
          .class(
            "group-mark grid size-10 cursor-pointer place-items-center rounded-lg has-checked:bg-ink/10 focus-within:outline-2",
          )
          .attr("title", color ?? "No colour")
          .attr("data-color", color ?? "none")
          .children(
            h.input
              .class("sr-only")
              .attrs({ type: "radio", name: "color", "aria-label": color ?? "No colour" })
              .disabled(options.disabled)
              .checked(options.value === color)
              .on("change", () => options.onChoose(color)),
            h.span
              .class(
                "grid size-6 place-items-center rounded-full border border-ink-muted/60 " +
                  (color ? "bg-current" : "bg-canvas"),
              )
              .children(
                options.value === color &&
                  h.span
                    .class("grid size-4 place-items-center rounded-full bg-surface text-ink")
                    .children(Icon(h, Check, "size-3")),
              ),
          ),
      ),
    ),
  );
}
