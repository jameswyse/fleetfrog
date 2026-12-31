import { Schema } from "effect";

import { SettingsRow, SettingsSection } from "#/ui/SettingsSection.ts";
import { Switch } from "#/ui/TextField.ts";
import { MachinePurpose, type MachineFeature } from "@fleetfrog/protocol/domain/machineFeature";

import { featureLabels } from "./featureLabels.ts";
import { PurposeSelect } from "./PurposeSelect.ts";

import type { Html } from "effect/ui/html";

export const MachineChoices = Schema.Struct({
  purpose: Schema.NullOr(MachinePurpose),
  repositories: Schema.Boolean,
  sessions: Schema.NullOr(Schema.Boolean),
});

export function NewMachineFields<M>(
  h: Html.H<M>,
  options: {
    readonly settings: typeof MachineChoices.Type;
    readonly disabled: boolean;
    readonly onChoosePurpose: (purpose: MachinePurpose | null) => M;
    readonly onSwitch: (feature: MachineFeature, enabled: boolean) => M;
  },
) {
  const { settings, disabled } = options;

  return SettingsSection(h, {
    title: "Settings",
    children: [
      SettingsRow(h, {
        title: "Purpose",
        description: "Sets the default for repository scanning.",
        htmlFor: "new-machine-purpose",
        control: PurposeSelect(h, {
          id: "new-machine-purpose",
          purpose: settings.purpose,
          disabled,
          descriptionId: "new-machine-purpose-description",
          onChoose: options.onChoosePurpose,
        }),
      }),
      SettingsRow(h, {
        title: featureLabels.repositories,
        description: "Shows this machine's Git repositories in Repos.",
        htmlFor: "new-machine-repositories",
        control: Switch(h, {
          id: "new-machine-repositories",
          label: featureLabels.repositories,
          checked: settings.repositories,
          disabled,
          descriptionId: "new-machine-repositories-description",
          onToggle: (enabled) => options.onSwitch("repositories", enabled),
        }),
      }),
      h.div.class("px-5 py-4 max-xs:px-3").children(
        h.fieldset.attr("aria-describedby", "session-details").children(
          h.legend.class("text-sm font-medium").children("Send coding sessions to this hub?"),
          h.p
            .attr("id", "session-details")
            .class("mt-0.5 text-sm text-ink-muted")
            .children(
              "This includes past and future chats with Claude, Codex and other agents, plus tool calls, costs, usage and plan limits.",
            ),
          h.div.class("mt-2 flex flex-wrap gap-x-4").children(
            [true, false].map((answer) =>
              h.label
                .key(String(answer))
                .class("inline-flex min-h-9 items-center gap-2 pe-3 text-sm font-medium")
                .children(
                  h.input
                    .attrs({ type: "radio", name: "sessions", value: String(answer), required: "" })
                    .class("size-4 accent-accent")
                    .disabled(disabled)
                    .checked(settings.sessions === answer)
                    .on("change", options.onSwitch("sessions", answer)),
                  answer ? "Yes" : "No",
                ),
            ),
          ),
        ),
      ),
    ],
  });
}
