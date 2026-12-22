import { Cpu, HardDrive, MemoryStick } from "lucide";

import type { ReadingMetric } from "./readingSeries.ts";

export const readingLabels = {
  cpu: "CPU",
  memory: "Memory",
  disk: "Disk",
} satisfies Record<ReadingMetric, string>;

export const readingIcons = { cpu: Cpu, memory: MemoryStick, disk: HardDrive };
