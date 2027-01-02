import { ArrowUpRight } from "lucide";

import { CopyIconButton } from "#/ui/CopyIconButton.ts";
import { Icon } from "#/ui/Icon.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { buildName } from "@fleetfrog/protocol/domain/buildName";
import { disksForTotal, type Disk } from "@fleetfrog/protocol/domain/disk";

import { FactTable } from "./FactTable.ts";
import { currentLink } from "./networkLink.ts";
import {
  describeProcessorCount,
  formatDiskSize,
  formatMemory,
  shortProcessorName,
} from "./systemFormat.ts";

import type { DateTime } from "effect";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { Machine } from "@fleetfrog/protocol/domain/fleet";
import type { SystemInfo } from "@fleetfrog/protocol/domain/machine";
import type { TailscaleDevice } from "@fleetfrog/protocol/domain/tailscale";

import type { Fact } from "./FactTable.ts";
import type { DescribedMachine } from "./fleetView.ts";

function describeModel({ model, hypervisor }: SystemInfo) {
  return model === null
    ? hypervisor && `Virtual machine, ${hypervisor}`
    : [model.name, model.detail].filter(Boolean).join(", ");
}

function describeDisks(disks: ReadonlyArray<Disk>) {
  const size = formatDiskSize(disks.reduce((total, { totalBytes }) => total + totalBytes, 0));

  return disks.length === 1 ? size : `${disks.length} disks, ${size}`;
}

function when<M>(h: Html.H<M>, key: string, at: DateTime.Utc | null) {
  return at === null ? "Not yet" : RelativeTime(h, { key, props: { at } });
}

function repositoryFacts<M>(
  h: Html.H<M>,
  { info: { system, githubCli }, lastStatusAt, lastDiscoveryAt }: Machine,
): ReadonlyArray<Fact<M>> {
  return [
    ["Last scan", when(h, "status", lastStatusAt)],
    ["Last folder search", when(h, "discovery", lastDiscoveryAt)],
    ["Git", system?.versions.git],
    [
      "GitHub CLI",
      githubCli._tag === "Unavailable"
        ? "Not available"
        : h.span.children(
            "Signed in as ",
            h.a
              .attrs({
                href: "https://github.com/" + encodeURIComponent(githubCli.login),
                target: "_blank",
                rel: "noreferrer",
              })
              .class(
                "inline-flex max-w-full items-center gap-0.5 text-accent-text underline-offset-2 hover:underline",
              )
              .children(
                h.span
                  .attr("data-personal", "")
                  .class("min-w-0 max-xs:wrap-break-word")
                  .children(githubCli.login),
                Icon(h, ArrowUpRight, "size-3.5"),
                h.span.class("sr-only").children(" (opens in a new tab)"),
              ),
          ),
    ],
  ];
}

function tailscaleFacts<M>(
  h: Html.H<M>,
  { name, addresses, connection, version, updateAvailable, keyExpiresAt }: TailscaleDevice,
  keyExpired: boolean,
): ReadonlyArray<Fact<M>> {
  const copied = (label: string, text: string) =>
    h.span
      .class("inline-flex max-w-full items-center gap-1")
      .children(
        h.span.class("min-w-0 wrap-anywhere").children(text),
        h.span
          .class("-me-1.75")
          .children(CopyIconButton(h, { key: label, props: { label: `Copy ${label}`, text } })),
      );

  const [address] = addresses;

  return [
    [
      "Status",
      connection._tag === "Online"
        ? "Connected"
        : connection.lastSeenAt === null
          ? "Not connected"
          : h.span.children(
              "Last seen ",
              RelativeTime(h, { key: "seen", props: { at: connection.lastSeenAt } }),
            ),
    ],
    ["Address", address !== undefined && copied("Tailscale address", address)],
    ["Name", copied("Tailscale name", name)],
    [
      "Version",
      updateAvailable ? [version, "update available"].filter(Boolean).join(", ") : version,
    ],
    [
      keyExpired ? "Key expired" : "Key expires",
      keyExpiresAt !== null && RelativeTime(h, { key: "key", props: { at: keyExpiresAt } }),
    ],
  ];
}

export function MachineFacts<M, R>(
  h: Html.H<M>,
  {
    described: { machine, endingKey },
    codingAgents,
  }: { readonly described: DescribedMachine; readonly codingAgents: View.Content<M, R> },
) {
  const { info, usage } = machine;
  const { system } = info;
  const disks = disksForTotal(usage?.disks ?? []);

  const column = h.div.class("min-w-0 space-y-6");

  return h.div.class("grid gap-x-7 gap-y-6 @min-[52rem]:grid-cols-2").children(
    column.children(
      FactTable(h, "System", [
        ["Hostname", info.hostname],
        ["SSH name", machine.sshName],
        ["Model", system && describeModel(system)],
        [
          "Processor",
          system &&
            h.span
              .attr("title", system.cpu.model)
              .children(
                `${shortProcessorName(system.cpu.model)}, ${describeProcessorCount(system)}`,
              ),
        ],
        ["Memory", system && formatMemory(system.memoryBytes)],
        [disks.length > 1 ? "Disks" : "Disk", disks.length > 0 && describeDisks(disks)],
        ["Operating system", system && `${system.os}, ${system.architecture}`],
        ["Network", currentLink(machine)?.description],
      ]),
      machine.tailscale !== null &&
        FactTable(
          h,
          "Tailscale",
          tailscaleFacts(h, machine.tailscale, endingKey?.expired ?? false),
        ),
    ),
    column.children(
      FactTable(h, "FleetFrog agent", [
        ["Version", buildName(info.agentVersion, info.agentCommit)],
        ...(machine.features.repositories ? repositoryFacts(h, machine) : []),
      ]),
      codingAgents,
    ),
  );
}
