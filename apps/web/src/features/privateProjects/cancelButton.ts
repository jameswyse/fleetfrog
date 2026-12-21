import { action } from "./directoryModel.ts";

import type { Html } from "effect/ui/html";

export function cancelButton<M>(h: Html.H<M>, options: { blocked: boolean; cancelled: M }) {
  return h.button
    .class(action)
    .attr("type", "button")
    .disabled(options.blocked)
    .on("click", options.cancelled)
    .children("Cancel");
}
