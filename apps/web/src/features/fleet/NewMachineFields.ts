import { SettingsRow, SettingsSection } from "#/ui/SettingsSection.ts";
import { Switch } from "#/ui/TextField.ts";

import { featureLabels } from "./featureLabels.ts";
import { PurposeSelect } from "./PurposeSelect.ts";

import type { Html } from "effect/ui/html";

import type { NewMachineSettings } from "@fleetfrog/protocol/dashboard/rpcs";
import type { MachineFeature, MachinePurpose } from "@fleetfrog/protocol/domain/machineFeature";

const featureDescriptions = {
  repositories: "Finds the machine's Git repositories and shows them in Repos.",
  sessions:
    "Sends this hub the machine's Claude Code, Codex and other coding sessions, with their cost, usage and plan limits.",
} satisfies Record<MachineFeature, string>;

export function NewMachineFields<M>(
  h: Html.H<M>,
  options: {
    readonly settings: NewMachineSettings;
    readonly disabled: boolean;
    readonly onChoosePurpose: (purpose: MachinePurpose | null) => M;
    readonly onSwitch: (feature: MachineFeature, enabled: boolean) => M;
  },
) {
  const { settings, disabled } = options;

  const featureRow = (feature: MachineFeature) => {
    const id = "new-machine-" + feature;

    return SettingsRow(h, {
      title: featureLabels[feature],
      description: featureDescriptions[feature],
      htmlFor: id,
      control: Switch(h, {
        id,
        label: featureLabels[feature],
        checked: settings.features[feature],
        disabled,
        descriptionId: id + "-description",
        onToggle: (enabled) => options.onSwitch(feature, enabled),
      }),
    });
  };

  return SettingsSection(h, {
    title: "Settings",
    children: [
      SettingsRow(h, {
        title: "Purpose",
        description: "Sets the features below. You can change them here or later.",
        htmlFor: "new-machine-purpose",
        control: PurposeSelect(h, {
          id: "new-machine-purpose",
          purpose: settings.purpose,
          disabled,
          descriptionId: "new-machine-purpose-description",
          onChoose: options.onChoosePurpose,
        }),
      }),
      featureRow("repositories"),
      featureRow("sessions"),
    ],
  });
}
