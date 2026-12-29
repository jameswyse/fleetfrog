import { CircleCheck, CircleDashed, Split } from "lucide";

import type { ProjectRecord } from "@fleetfrog/protocol/projects";

const kinds = {
  decision: { icon: Split, label: "Decision", tone: "" },
  claimed: { icon: CircleDashed, label: "Claimed result", tone: "" },
  confirmed: { icon: CircleCheck, label: "Confirmed by you", tone: "font-medium text-clean" },
} as const;

export const recordKind = ({ kind, confirmedAt }: ProjectRecord) =>
  kinds[kind === "decision" ? kind : confirmedAt === null ? "claimed" : "confirmed"];
