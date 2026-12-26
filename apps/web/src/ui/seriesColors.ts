import { Schema } from "effect";

import { agentBrand, modelBrand } from "#/ui/brands.ts";

import type { Brand } from "#/ui/brands.ts";
import type { UsageGrouping } from "@fleetfrog/protocol/domain/usage";

export const SeriesColor = Schema.Literals([
  "anthropic-1",
  "anthropic-2",
  "anthropic-3",
  "openai-1",
  "openai-2",
  "openai-3",
  "deepseek-1",
  "deepseek-2",
  "deepseek-3",
  "xai-1",
  "xai-2",
  "pi-1",
  "opencode-1",
  "kimi-1",
  "kimi-2",
  "google-1",
  "google-2",
  "zai-1",
  "chart-1",
  "chart-2",
  "chart-3",
  "chart-4",
  "chart-5",
  "chart-6",
]);
export type SeriesColor = typeof SeriesColor.Type;

export const totalColor = "chart-1" satisfies SeriesColor;

const brandShades = {
  anthropic: ["anthropic-1", "anthropic-2", "anthropic-3"],
  openai: ["openai-1", "openai-2", "openai-3"],
  deepseek: ["deepseek-1", "deepseek-2", "deepseek-3"],
  xai: ["xai-1", "xai-2"],
  pi: ["pi-1"],
  opencode: ["opencode-1"],
  kimi: ["kimi-1", "kimi-2"],
  google: ["google-1", "google-2"],
  zai: ["zai-1"],
} as const satisfies Record<Brand, ReadonlyArray<SeriesColor>>;

const unbranded: ReadonlyArray<SeriesColor> = [
  "chart-1",
  "chart-2",
  "chart-3",
  "chart-4",
  "chart-5",
  "chart-6",
];

const paints = {
  "anthropic-1": { fill: "fill-anthropic-1", swatch: "bg-anthropic-1" },
  "anthropic-2": { fill: "fill-anthropic-2", swatch: "bg-anthropic-2" },
  "anthropic-3": { fill: "fill-anthropic-3", swatch: "bg-anthropic-3" },
  "openai-1": { fill: "fill-openai-1", swatch: "bg-openai-1" },
  "openai-2": { fill: "fill-openai-2", swatch: "bg-openai-2" },
  "openai-3": { fill: "fill-openai-3", swatch: "bg-openai-3" },
  "deepseek-1": { fill: "fill-deepseek-1", swatch: "bg-deepseek-1" },
  "deepseek-2": { fill: "fill-deepseek-2", swatch: "bg-deepseek-2" },
  "deepseek-3": { fill: "fill-deepseek-3", swatch: "bg-deepseek-3" },
  "xai-1": { fill: "fill-xai-1", swatch: "bg-xai-1" },
  "xai-2": { fill: "fill-xai-2", swatch: "bg-xai-2" },
  "pi-1": { fill: "fill-pi-1", swatch: "bg-pi-1" },
  "opencode-1": { fill: "fill-opencode-1", swatch: "bg-opencode-1" },
  "kimi-1": { fill: "fill-kimi-1", swatch: "bg-kimi-1" },
  "kimi-2": { fill: "fill-kimi-2", swatch: "bg-kimi-2" },
  "google-1": { fill: "fill-google-1", swatch: "bg-google-1" },
  "google-2": { fill: "fill-google-2", swatch: "bg-google-2" },
  "zai-1": { fill: "fill-zai-1", swatch: "bg-zai-1" },
  "chart-1": { fill: "fill-chart-1", swatch: "bg-chart-1" },
  "chart-2": { fill: "fill-chart-2", swatch: "bg-chart-2" },
  "chart-3": { fill: "fill-chart-3", swatch: "bg-chart-3" },
  "chart-4": { fill: "fill-chart-4", swatch: "bg-chart-4" },
  "chart-5": { fill: "fill-chart-5", swatch: "bg-chart-5" },
  "chart-6": { fill: "fill-chart-6", swatch: "bg-chart-6" },
} satisfies Record<SeriesColor, { readonly fill: string; readonly swatch: string }>;

const sharedPaint = { fill: "fill-chart-rest", swatch: "bg-chart-rest" };

export const brandPaint = (brand: Brand) => paints[brandShades[brand][0]];

export function seriesPaint(color: SeriesColor | null) {
  return color === null ? sharedPaint : paints[color];
}

export function colorsFor(by: UsageGrouping, id: string | null): ReadonlyArray<SeriesColor> {
  const brand = by === "agent" ? agentBrand(id) : by === "model" ? modelBrand(id) : null;

  if (brand === null) {
    return unbranded;
  }

  const shades = brandShades[brand];

  return by === "agent" ? shades.slice(0, 1) : shades;
}
