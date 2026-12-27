import { formatDiskSize } from "../fleet/systemFormat.ts";

import type { CheckoutDiskUse } from "@fleetfrog/protocol/domain/diskUse";

export const fileSize = (bytes: number) =>
  bytes > 0 && bytes < 1_000_000 ? "<1 MB" : formatDiskSize(bytes);

export const folderSize = (use: CheckoutDiskUse) =>
  (use.incomplete ? "At least " : "") + fileSize(use.bytes);
