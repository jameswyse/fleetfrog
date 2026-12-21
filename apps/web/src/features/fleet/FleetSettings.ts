import { Schema } from "effect";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { MachineKindIcon } from "#/ui/Icon.ts";
import { SidebarPage } from "#/ui/SidebarLayout.ts";
import {
  machineKind,
  machineLabel,
  type Machine,
  type Fleet,
} from "@fleetfrog/protocol/domain/fleet";

import { describeDisk, formatMemory, formatMemoryInUse } from "../settings/fleet/systemFormat.ts";
import { currentFleet, settingsFleet, waitingForHub } from "../settings/settingsFleet.ts";
import { AgentUpdateChip, UpdateAllAgents } from "./AgentUpdate.ts";
import { ConnectionText, describeHardware, repositoryCount } from "./MachineStatus.ts";
import { LoadPills, UsageMeter } from "./SystemMeters.ts";

const cell = "px-4 py-3 align-middle";

export function MachineRow<M>(
  h: Html.H<M>,
  { fleet, machine }: { fleet: Fleet; machine: Machine },
) {
  const { system } = machine.info;
  const { usage, connection } = machine;
  const online = connection._tag === "Online";
  const reading = cell + (online ? "" : " opacity-60");
  const disk = usage?.disk && usage.disk.totalBytes > 0 ? describeDisk(usage.disk) : null;

  return h.tr
    .key(machine.id)
    .class("relative cursor-pointer hover:bg-surface-raised")
    .children(
      h.th
        .attr("scope", "row")
        .class(cell + " text-start font-normal")
        .children(
          h.div.class("flex items-center gap-3").children(
            h.span
              .attr("aria-hidden", "true")
              .class("size-2 shrink-0 rounded-full " + (online ? "bg-clean" : "bg-ink-muted")),
            MachineKindIcon(h, machineKind(machine), "size-5 text-ink-muted"),
            h.div.class("min-w-0").children(
              h.div.class("flex flex-wrap items-center gap-x-2 gap-y-1").children(
                h.a
                  .attr("href", AppRoute.Machine.href({ params: { machineId: machine.id } }))
                  .class(
                    "font-medium underline-offset-2 after:absolute after:inset-0 hover:underline",
                  )
                  .children(machineLabel(machine)),
                h.span.class("sr-only").children(online ? ", online" : ", offline"),
                AgentUpdateChip(h, { fleet, machine }),
              ),
              h.p.class("mt-0.5 text-ink-muted").children(describeHardware(machine)),
              !online &&
                h.p.class("mt-0.5 text-ink-muted").children(ConnectionText(h, { machine })),
            ),
          ),
        ),
      h.td.class(cell + " tabular-nums").children(String(repositoryCount(fleet, machine))),
      h.td.class(reading).children(
        system &&
          usage &&
          LoadPills(h, {
            loadAverage: usage.loadAverage,
            cores: system.cpu.cores,
            labels: "Bare",
          }),
      ),
      h.td.class(reading).children(
        system &&
          usage &&
          usage.memoryUsedBytes !== null &&
          UsageMeter(h, {
            usedShare: system.memoryBytes === 0 ? 0 : usage.memoryUsedBytes / system.memoryBytes,
            description:
              formatMemoryInUse(usage.memoryUsedBytes) + " of " + formatMemory(system.memoryBytes),
          }),
      ),
      h.td.class(reading).children(
        disk &&
          UsageMeter(h, {
            usedShare: disk.usedShare,
            purgeableShare: disk.purgeable?.share ?? 0,
            description:
              disk.used +
              " of " +
              disk.total +
              (disk.purgeable ? ", plus " + disk.purgeable.amount + " purgeable" : ""),
          }),
      ),
    );
}

export const FleetSettings = Html.component({
  name: "FleetSettings",
  props: Schema.Struct({ route: AppRoute.subset(["Fleet"]) }),
  model: Schema.Null,
  message: Schema.Never,
  queries: { fleet: settingsFleet },
}).make({
  init: () => null,
  update: () => null,
  view: (h) => {
    const fleet = currentFleet(h.queries.fleet);

    return SidebarPage(h, {
      title: "Fleet",
      action: h.div
        .class("flex items-center gap-3")
        .children(
          fleet && UpdateAllAgents(h, { key: "updates", props: { fleet } }),
          h.a
            .attr("href", AppRoute.Pair.href())
            .class(
              "inline-flex min-h-9 items-center rounded-md bg-accent px-3 text-sm font-medium text-accent-ink hover:bg-accent-hover",
            )
            .children("Pair a machine"),
        ),
      content: [
        fleet === null
          ? waitingForHub(h)
          : fleet.machines.length === 0
            ? h.div
                .class("rounded-xl border border-dashed border-line px-5 py-12 text-center text-sm")
                .children(
                  h.p.class("font-medium").children("No machines are paired yet"),
                  h.p
                    .class("mt-1 text-ink-muted")
                    .children(
                      "Each machine runs an agent that reports its repositories to this hub.",
                    ),
                )
            : h.div
                .class("relative overflow-x-auto rounded-xl border border-line bg-surface")
                .children(
                  h.table
                    .class("w-full min-w-3xl text-sm")
                    .children(
                      h.caption
                        .class("sr-only")
                        .children("Paired machines. Open one to see its settings and system."),
                      h.thead
                        .class("border-b border-line text-xs text-ink-muted")
                        .children(
                          h.tr(
                            [
                              "Machine",
                              "Repositories",
                              "Load (1, 5 and 15 min)",
                              "Memory",
                              "Disk",
                            ].map((title) =>
                              h.th
                                .attr("scope", "col")
                                .class("px-4 py-2.5 text-start font-medium")
                                .children(title),
                            ),
                          ),
                        ),
                      h.tbody
                        .class("divide-y divide-line")
                        .children(
                          fleet.machines.map((machine) => MachineRow(h, { fleet, machine })),
                        ),
                    ),
                ),
      ],
    });
  },
});
