import { RelativeTime } from "#/ui/RelativeTime.ts";
import { Tier } from "@fleetfrog/protocol/domain/action";

import { shortProcessorName } from "./systemFormat.ts";

import type { Html } from "effect/ui/html";

import type { Fleet, Machine } from "@fleetfrog/protocol/domain/fleet";

export function ConnectionText<M>(h: Html.H<M>, { machine }: { readonly machine: Machine }) {
  const { connection } = machine;

  if (connection._tag === "Online") {
    return h.span.children(
      "Online since ",
      RelativeTime(h, { key: machine.id, props: { at: connection.since } }),
    );
  }

  if (connection.lastSeenAt === null) {
    return h.span.children("Never connected");
  }

  return h.span.children(
    "Offline, last seen ",
    RelativeTime(h, { key: machine.id, props: { at: connection.lastSeenAt } }),
  );
}

export function ConnectionStatus<M>(h: Html.H<M>, { machine }: { readonly machine: Machine }) {
  const online = machine.connection._tag === "Online";

  return h.span
    .class(`flex items-center gap-2 ${online ? "text-clean" : "text-ink-muted"}`)
    .children(
      h.span
        .attr("aria-hidden", "true")
        .class(`size-2 shrink-0 rounded-full ${online ? "bg-clean" : "bg-ink-muted"}`),
      ConnectionText(h, { machine }),
    );
}

const tierPhrases = {
  git: "Git actions",
  cleanup: "cleanup actions",
  update: "agent updates",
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
  const tiers = Tier.literals.filter((tier) => tier !== "update" || updatesItself);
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

export function repositoryCount(fleet: Fleet, machine: Machine): number {
  return fleet.repositories.filter(({ checkouts }) =>
    checkouts.some(({ machineId }) => machineId === machine.id),
  ).length;
}

export function describePlatform(machine: Machine): string {
  return machine.info.platform === "darwin" ? "macOS" : "Linux";
}

export function describeHardware(machine: Machine): string {
  const { system } = machine.info;

  if (system === null) {
    return describePlatform(machine);
  }

  const kind = system.model?.name ?? (system.hypervisor === null ? null : "Virtual machine");

  return [kind, shortProcessorName(system.cpu.model), system.os]
    .filter((part) => part !== null)
    .join(" · ");
}
