import { Plus } from "lucide";

import { Icon } from "#/ui/Icon.ts";

import { addButtonClass } from "../overview/OverviewToolbar.ts";

import type { Renderer } from "effect/ui";
import type { Html } from "effect/ui/html";

export function addTo<M>(
  h: Html.H<M>,
  options: {
    readonly label: string;
    readonly ref: Renderer.Ref<HTMLButtonElement>;
    readonly disabled: boolean;
    readonly onPress: M;
  },
) {
  const { label, ref, disabled, onPress } = options;

  return h.button
    .key("add")
    .ref(ref)
    .attr("type", "button")
    .disabled(disabled)
    .class(addButtonClass)
    .on("click", onPress)
    .children(Icon(h, Plus), h.span.class("max-md:sr-only").children(label));
}
