import { agentBrands } from "./brands.ts";

import type { Html } from "effect/ui/html";

import type { HistoryTool } from "@fleetfrog/protocol/domain/history";

import type { Brand } from "./brands.ts";

const colors = {
  anthropic: "text-anthropic-1",
  openai: "text-openai-1",
  deepseek: "text-deepseek-1",
  xai: "text-xai-1",
  pi: "text-pi-1",
  opencode: "text-ink",
  kimi: "text-kimi-1",
  google: "text-google-1",
  zai: "text-zai-1",
} satisfies Record<Brand, string>;

const spokes = ["0", "30", "60", "90", "120", "150"];

function mark<M>(h: Html.H<M>, brand: Brand) {
  switch (brand) {
    case "anthropic":
      return spokes.map((angle) =>
        h.path.key(angle).attrs({ d: "M12 2v20", transform: `rotate(${angle} 12 12)` }),
      );
    case "openai":
      return [
        h.path.key("frame").attr("d", "m12 2 9 5v10l-9 5-9-5V7z"),
        h.path.key("prompt").attr("d", "m7 10 3 2-3 2m6 0h4"),
      ];
    case "xai":
      return [
        h.path.key("orbit").attr("d", "M5 17a9 9 0 0 1 12-12M19 7a9 9 0 0 1-12 12"),
        h.path.key("slash").attr("d", "M2 22 22 2 12 14"),
      ];
    case "pi":
      return [
        h.path.key("blocks").attrs({
          d: "M3 3h13.5v9H12v4.5H7.5V21H3zM7.5 7.5V12H12V7.5zM16.5 12H21v9h-4.5z",
          fill: "currentColor",
          stroke: "none",
        }),
      ];
    case "opencode":
      return [
        h.path
          .key("frame")
          .attrs({ d: "M4 2h16v20H4zM8 6v12h8V6z", fill: "currentColor", stroke: "none" }),
        h.path.key("shade").attrs({
          d: "M8 10h8v8H8z",
          fill: "currentColor",
          "fill-opacity": "0.2",
          stroke: "none",
        }),
      ];
    case "kimi":
      return [
        h.path.key("face").attrs({
          d: "M11 4a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM8.4 9.6a1.2 1.2 0 0 1 2.4 0v2.8a1.2 1.2 0 0 1-2.4 0ZM13.6 9.6a1.2 1.2 0 0 1 2.4 0v2.8a1.2 1.2 0 0 1-2.4 0Z",
          fill: "currentColor",
          "fill-rule": "evenodd",
          stroke: "none",
        }),
        h.path.key("moon").attrs({
          d: "M20.5 1.5a2 2 0 1 0 0 4 2 2 0 0 0 0-4Z",
          fill: "currentColor",
          stroke: "none",
        }),
      ];
    case "zai":
      return [
        h.path.key("z").attrs({
          d: "M4 4h17l-3 4H2zm2 12 6-8h6l-6 8zm0 0h16l-3 4H3z",
          fill: "currentColor",
          stroke: "none",
        }),
      ];
    case "google":
      return [
        h.path.key("spark").attrs({
          d: "M12 1c.9 6 4.6 10.1 11 11-6.4.9-10.1 5-11 11-.9-6-4.6-10.1-11-11 6.4-.9 10.1-5 11-11Z",
          fill: "currentColor",
          stroke: "none",
        }),
      ];
    case "deepseek":
      return [
        h.path
          .key("whale")
          .attr(
            "d",
            "M2 13c0-3 2-5 5-5 4 0 5 5 9 5 2 0 3-2 3-4-2 0-4-2-4-5 2 0 4 1 5 3l3-2c0 3-1 4-2 5 0 6-4 10-10 10-5 0-9-3-9-7Z",
          ),
        h.path.key("eye").attr("d", "M6.5 12.5h.1"),
        h.path.key("fin").attr("d", "m10 15 3 2"),
      ];

    default: {
      const _exhaustive: never = brand;

      return _exhaustive;
    }
  }
}

export function BrandIcon<M>(h: Html.H<M>, brand: Brand, className = "size-4") {
  return h.svg
    .class(`shrink-0 ${colors[brand]} ${className}`)
    .attrs({
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": brand === "anthropic" ? "2.7" : "2",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true",
    })
    .children(mark(h, brand));
}

export function AgentIcon<M>(h: Html.H<M>, agent: HistoryTool, className?: string) {
  return BrandIcon(h, agentBrands[agent], className);
}
