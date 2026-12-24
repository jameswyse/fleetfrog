import { Tier } from "@fleetfrog/protocol/domain/action";

import type { Html } from "effect/ui/html";

import type { Machine } from "@fleetfrog/protocol/domain/fleet";
import type { MachineFeature } from "@fleetfrog/protocol/domain/machineFeature";

const tierFeatures = {
  git: "repositories",
  cleanup: "repositories",
  update: null,
  sessions: "sessions",
} satisfies Record<Tier, MachineFeature | null>;

const tierPhrases = {
  git: "Git actions",
  cleanup: "cleanup actions",
  update: "agent updates",
  sessions: "session collection",
} satisfies Record<Tier, string>;

const tierList = new Intl.ListFormat("en-AU", { type: "conjunction" });

function capitalised(text: string) {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

export function ActionsText<M>(h: Html.H<M>, { machine }: { readonly machine: Machine }) {
  if (machine.connection._tag === "Offline") {
    return h.span.children("Known when the machine is online");
  }

  if (!machine.connection.capabilities.policyReadable) {
    return h.span.children(
      "None. The policy file on this machine can't be read. To replace it, run ",
      h.code.children("fleetfrog allow git"),
      " there.",
    );
  }

  const { allowedTiers, updatesItself } = machine.connection.capabilities;

  const tiers = Tier.literals.filter((tier) => {
    const feature = tierFeatures[tier];

    return tier === "update" ? updatesItself : feature === null || machine.features[feature];
  });

  if (tiers.length === 0) {
    return null;
  }

  const allowed = tiers.filter((tier) => allowedTiers.includes(tier));
  const denied = tiers.filter((tier) => !allowedTiers.includes(tier));
  const allowedList = tierList.format(allowed.map((tier) => tierPhrases[tier]));

  if (denied.length === 0) {
    return h.span.children(`${capitalised(allowedList)} allowed`);
  }

  return h.span.children(
    (allowed.length === 0 ? "Nothing allowed" : `Only ${allowedList} allowed`) +
      ". To allow the rest, run ",
    denied.map((tier, index) =>
      h.span.key(tier).children(index > 0 && " and ", h.code.children(`fleetfrog allow ${tier}`)),
    ),
    " on the machine.",
  );
}
