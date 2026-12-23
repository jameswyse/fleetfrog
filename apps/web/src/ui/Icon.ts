import { HardDrive, type IconNode } from "lucide";

import { logoPaths, type GitHost } from "./gitHost.ts";

import type { Html } from "effect/ui/html";

export function Icon<M>(h: Html.H<M>, node: IconNode, className = "") {
  return h.svg
    .class("shrink-0 " + className)
    .attrs({
      width: "16",
      height: "16",
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "2",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true",
    })
    .children(
      node.map(([tag, attrs]) => {
        switch (tag) {
          case "path":
          case "rect":
          case "line":
          case "circle":
          case "ellipse":
          case "polygon":
          case "polyline":
            return h[tag].attrs(
              Object.fromEntries(
                Object.entries(attrs).map(([key, value]) => [key, value?.toString()]),
              ),
            );
          default:
            return null;
        }
      }),
    );
}

export function HostIcon<M>(h: Html.H<M>, host: GitHost, className = "") {
  return host.logo === null
    ? Icon(h, HardDrive, className)
    : h.svg
        .class("size-4 shrink-0 " + className)
        .attrs({ viewBox: "0 0 24 24", fill: host.colour ?? "currentColor", "aria-hidden": "true" })
        .children(h.path.attr("d", logoPaths[host.logo]));
}
