import { Select } from "#/ui/Select.ts";
import { MachinePurpose } from "@fleetfrog/protocol/domain/machineFeature";

import type { Html } from "effect/ui/html";

import type { MachineFeature } from "@fleetfrog/protocol/domain/machineFeature";

export const purposeLabels = {
  development: "Development",
  server: "Server",
  storage: "Storage",
  network: "Network",
  virtualization: "Virtualisation",
} satisfies Record<MachinePurpose, string>;

export const featureLabels = {
  repositories: "Repositories",
  sessions: "Agent sessions",
} satisfies Record<MachineFeature, string>;

export function PurposeSelect<M>(
  h: Html.H<M>,
  options: {
    readonly id: string;
    readonly purpose: MachinePurpose | null;
    readonly disabled: boolean;
    readonly descriptionId?: string;
    readonly onChoose: (purpose: MachinePurpose | null) => M;
  },
) {
  return Select(h, {
    className: "w-64 max-w-full",
    element: h.select
      .attrs({ id: options.id, "aria-describedby": options.descriptionId })
      .value(options.purpose ?? "")
      .disabled(options.disabled)
      .on("change", ({ value }) =>
        options.onChoose(MachinePurpose.literals.find((purpose) => purpose === value) ?? null),
      ),
    children: [
      h.option.key("none").attr("value", "").children("Not set"),
      ...MachinePurpose.literals.map((purpose) =>
        h.option.key(purpose).attr("value", purpose).children(purposeLabels[purpose]),
      ),
    ],
  });
}
