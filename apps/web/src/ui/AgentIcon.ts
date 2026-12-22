import type { Html } from "effect/ui/html";

import type { HistoryTool } from "@fleetfrog/protocol/domain/history";

const spokes = ["0", "30", "60", "90", "120", "150"];

export function AgentIcon<M>(h: Html.H<M>, agent: typeof HistoryTool.Type, className = "") {
  return h.svg
    .class("size-4 shrink-0 " + className)
    .attrs({
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": agent === "claude-code" ? "2.7" : "2",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true",
    })
    .children(
      agent === "claude-code"
        ? spokes.map((angle) =>
            h.path.key(angle).attrs({ d: "M12 2v20", transform: `rotate(${angle} 12 12)` }),
          )
        : [
            h.path.key("frame").attr("d", "m12 2 9 5v10l-9 5-9-5V7z"),
            h.path.key("prompt").attr("d", "m7 10 3 2-3 2m6 0h4"),
          ],
    );
}
