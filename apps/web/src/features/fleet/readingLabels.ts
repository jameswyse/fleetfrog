import {
  ArrowDown,
  ArrowDownUp,
  ArrowUp,
  Cpu,
  Gpu,
  HardDrive,
  MemoryStick,
  Thermometer,
} from "lucide";

import type { ChartedMetric } from "@fleetfrog/protocol/domain/preferences";

import type { ReadingMetric } from "./readingSeries.ts";

export const readingLabels = {
  cpu: "CPU",
  memory: "Memory",
  gpu: "GPU",
  disk: "Disk",
  network: "Network",
  temperature: "CPU temperature",
} satisfies Record<ReadingMetric | ChartedMetric, string>;

export const networkDirections = [
  { name: "received", label: "Received", arrow: ArrowDown },
  { name: "sent", label: "Sent", arrow: ArrowUp },
] as const;

export const linePaints = [
  { stroke: "stroke-clean", fill: "fill-clean", swatch: "border-clean" },
  {
    stroke: "stroke-chart-1 [stroke-dasharray:5_5]",
    fill: "fill-chart-1",
    swatch: "border-dashed border-chart-1",
  },
] as const;

export const readingIcons = {
  cpu: Cpu,
  memory: MemoryStick,
  gpu: Gpu,
  disk: HardDrive,
  network: ArrowDownUp,
  temperature: Thermometer,
};
