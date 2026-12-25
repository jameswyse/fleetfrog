import { Chip } from "#/ui/Chip.ts";

import { countParts } from "../../actions/actionCopy.ts";

import type { Html } from "effect/ui/html";

import type { ChipTone } from "#/ui/Chip.ts";
import type { RunCounts, RunStatus } from "@fleetfrog/protocol/domain/activity";

const statusTones = {
  Running: "sync",
  Queued: "sync",
  Succeeded: "clean",
  Failed: "danger",
  Interrupted: "danger",
  Skipped: "changes",
  Cancelled: "neutral",
  MachineOffline: "neutral",
} satisfies Record<RunStatus, ChipTone>;

export function RunCountChips<M>(h: Html.H<M>, counts: RunCounts) {
  return h.span
    .class("flex flex-wrap gap-1.5")
    .children(
      countParts(counts).map(({ status, text }) =>
        Chip(h, statusTones[status]).key(status).children(text),
      ),
    );
}
