import { createHash } from "node:crypto";

import { Schema, Struct } from "effect";

import { machineInputs } from "@fleetfrog/protocol/dashboard/rpcs";
import { AutomationPatch } from "@fleetfrog/protocol/domain/automation";
import { CleanupChange } from "@fleetfrog/protocol/domain/cleanup";
import { IgnoredGithubOwnerChange } from "@fleetfrog/protocol/domain/github";
import { PriceChange } from "@fleetfrog/protocol/domain/modelPrices";
import { PollingPatch } from "@fleetfrog/protocol/domain/polling";
import { RepositoryLayout } from "@fleetfrog/protocol/domain/repositoryLayout";
import { IgnoredTailscaleDeviceChange } from "@fleetfrog/protocol/domain/tailscale";
import { LibrarySettings } from "@fleetfrog/protocol/library/libraryItem";

const unique = (items: readonly string[]) => new Set(items).size === items.length;

const layout = RepositoryLayout.check(
  Schema.makeFilter(
    ({ groups, pinned, collapsed }) =>
      unique(groups.map(({ id }) => id)) &&
      unique(groups.map(({ name }) => name.toLowerCase())) &&
      unique(groups.flatMap(({ repositories }) => repositories)) &&
      unique(pinned) &&
      unique(collapsed),
  ),
);

export const SettingAction = Schema.TaggedUnion({
  UpdatePolling: { input: PollingPatch },
  UpdatePrice: { input: PriceChange },
  UpdateCleanup: { input: CleanupChange },
  UpdateAutomation: { input: AutomationPatch },
  SetLibrarySettings: { input: LibrarySettings },
  SetRepositoryLayout: { input: layout },
  ChangeIgnoredGithubOwners: { input: IgnoredGithubOwnerChange },
  ChangeIgnoredTailscaleDevices: { input: IgnoredTailscaleDeviceChange },
  RenameMachine: { input: machineInputs.RenameMachine },
  SetMachineIcon: { input: machineInputs.SetMachineIcon },
  SetMachinePurpose: { input: machineInputs.SetMachinePurpose },
  SetMachineLinks: { input: machineInputs.SetMachineLinks },
  SetMachineDiskFigure: { input: machineInputs.SetMachineDiskFigure },
  SetMachineGroup: { input: machineInputs.SetMachineGroup },
  SaveMachineGroup: { input: machineInputs.SaveMachineGroup },
  ArrangeMachineGroups: { input: machineInputs.ArrangeMachineGroups },
  DeleteMachineGroup: { input: machineInputs.DeleteMachineGroup },
});
export type SettingAction = typeof SettingAction.Type;

export const areaOf = {
  UpdatePolling: "scanning",
  UpdatePrice: "prices",
  UpdateCleanup: "cleanup",
  UpdateAutomation: "automation",
  SetLibrarySettings: "library",
  SetRepositoryLayout: "repos",
  ChangeIgnoredGithubOwners: "github",
  ChangeIgnoredTailscaleDevices: "tailscale",
  RenameMachine: "machines",
  SetMachineIcon: "machines",
  SetMachinePurpose: "machines",
  SetMachineLinks: "machines",
  SetMachineDiskFigure: "machines",
  SetMachineGroup: "machines",
  SaveMachineGroup: "machine-groups",
  ArrangeMachineGroups: "machine-groups",
  DeleteMachineGroup: "machine-groups",
} as const satisfies Record<SettingAction["_tag"], string>;

export type Area = (typeof areaOf)[SettingAction["_tag"]];
export const areas = [...new Set(Object.values(areaOf))];

const help: Record<Area, string> = {
  scanning: "Set only the intervals to change, in seconds.",
  prices:
    "Overrides in US dollars per million tokens. Give a model as target to see its listed price and override. You can edit existing overrides but cannot add one for a listed model. Set price to null to remove an override. Prices apply to past sessions too.",
  cleanup: "Ignore a branch when looking for branches to clean up, or stop ignoring it.",
  automation:
    "Set only fields to change. Set emptyTrashDays to null to stop emptying trash, or increase it. Use Settings > Automation to start or shorten it.",
  library: "Set the maximum upload size in bytes.",
  repos:
    "Send the whole layout with your changes. Keep group IDs and order. Use distinct names and at most one group per repo. Use a new UUID for a new group.",
  github: "Ignore or show an unconnected GitHub owner. Manage tokens in Settings > GitHub.",
  tailscale: "Ignore or show a device by node ID. Manage credentials in Settings > Tailscale.",
  machines:
    "Give target as a machine ID to edit it. Purpose leaves features unchanged. Links replace the whole list. Use origins only, such as https://example.com. If links is null, edit links in the dashboard.",
  "machine-groups":
    "Save a group with its complete membership. Use a new UUID for a new group. Arrange all groups by ID. Deleting a group keeps the machines.",
};

const inputs = Struct.keys(SettingAction.cases).map((action) => {
  const schema = SettingAction.cases[action];
  const { schema: input, definitions } = Schema.toJsonSchemaDocument(schema.fields.input);

  return {
    action,
    area: areaOf[action],
    input: {
      ...input,
      additionalProperties: false,
      ...(Object.keys(definitions).length && { $defs: definitions }),
    },
  };
});

export function revisionOf(area: Area, current: unknown) {
  return createHash("sha256")
    .update(JSON.stringify([area, current]))
    .digest("hex");
}

export function settingsPage(area: Area, current: unknown, revision = revisionOf(area, current)) {
  return {
    current,
    help: help[area],
    revision,
    inputs: Object.fromEntries(
      inputs.filter((entry) => entry.area === area).map(({ action, input }) => [action, input]),
    ),
  };
}
