import { Tier } from "@fleetfrog/protocol/domain/action";
import { supportsAnyPermission, supportsPermission } from "@fleetfrog/protocol/domain/agentFeature";

import type { Html } from "effect/ui/html";

import type { Machine } from "@fleetfrog/protocol/domain/fleet";
import type { MachineFeature } from "@fleetfrog/protocol/domain/machineFeature";

const tierFeatures = {
  git: "repositories",
  cleanup: "repositories",
  update: null,
  sessions: "sessions",
  containers: null,
  "container-control": null,
  "container-cleanup": null,
  send: null,
  receive: null,
  management: null,
} satisfies Record<Tier, MachineFeature | null>;

const tierPhrases = {
  git: "Git actions",
  cleanup: "cleanup actions",
  update: "agent updates",
  sessions: "session collection",
  containers: "container collection",
  "container-control": "container control",
  "container-cleanup": "container clean-up",
  send: "sending files",
  receive: "receiving files",
  management: "dashboard management",
} satisfies Record<Tier, string>;

const tierList = new Intl.ListFormat("en-AU", { type: "conjunction" });

function capitalised(text: string) {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

export function ActionsText<M>(h: Html.H<M>, { machine }: { readonly machine: Machine }) {
  if (!supportsAnyPermission(machine)) {
    return null;
  }

  if (machine.connection._tag === "Offline") {
    return h.span.children("Known when the machine is online");
  }

  if (!machine.connection.capabilities.policyReadable) {
    return h.span.children(
      "None. The policy file on this machine can't be read. To replace it and allow Git, run ",
      h.code.children("fleetfrog agent allow git"),
      ". If fleetfrog --help lists allow at the top level, leave out agent.",
    );
  }

  const { allowedTiers, updatesItself } = machine.connection.capabilities;

  const tiers = Tier.literals.filter((tier) => {
    if (tier !== "management" && !supportsPermission(machine, tier)) {
      return false;
    }

    if (
      tier === "containers" ||
      tier === "container-control" ||
      tier === "container-cleanup" ||
      tier === "send" ||
      tier === "management" ||
      tier === "receive"
    ) {
      return allowedTiers.includes(tier);
    }

    const feature = tierFeatures[tier];

    return tier === "update" ? updatesItself : feature === null || machine.features[feature];
  });

  if (tiers.length === 0) {
    return null;
  }

  const allowed = tiers.filter((tier) => allowedTiers.includes(tier));
  const denied = tiers.filter((tier) => !allowedTiers.includes(tier));
  const allowedList = tierList.format(allowed.map((tier) => tierPhrases[tier]));

  if (machine.connection.capabilities.settings && allowedTiers.includes("management")) {
    return h.span.children(
      allowedList ? capitalised(allowedList) + " allowed" : "No permissions on",
    );
  }

  if (denied.length === 0) {
    return h.span.children(`${capitalised(allowedList)} allowed`);
  }

  return h.span.children(
    (allowed.length === 0 ? "Nothing allowed" : `Only ${allowedList} allowed`) +
      ". To allow the rest, update FleetFrog and run ",
    denied.map((tier, index) =>
      h.span
        .key(tier)
        .children(index > 0 && " and ", h.code.children(`fleetfrog agent allow ${tier}`)),
    ),
    " on the machine.",
  );
}
