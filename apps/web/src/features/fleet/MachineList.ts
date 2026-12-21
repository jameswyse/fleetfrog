import { Plus, Search } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { Icon, MachineKindIcon } from "#/ui/Icon.ts";
import { plural } from "#/ui/plural.ts";
import {
  machineKind,
  machineLabel,
  type Fleet,
  type Machine,
} from "@fleetfrog/protocol/domain/fleet";

import { AgentUpdateChip } from "./AgentUpdate.ts";
import { ConnectionStatus, describeHardware, repositoryCount } from "./MachineStatus.ts";
import { describeDisk, describeMemory, describeProcessorCount } from "./systemFormat.ts";
import { normalFill, UsageMeter } from "./SystemMeters.ts";

import type { Html } from "effect/ui/html";

const notReported = "Not reported yet";

function readings<M>(h: Html.H<M>, machine: Machine) {
  const { system } = machine.info;
  const { usage } = machine;

  if (!system || !usage) {
    return null;
  }

  const memory = describeMemory(usage, system);
  const disk = describeDisk(usage, system);

  return h.div.class("grid grid-cols-[auto_1fr] items-center gap-x-2 gap-y-1").children(
    h.span.class("col-span-2").children("Last reported usage"),
    h.span("CPU"),
    usage.cpuUsedShare === null
      ? h.span(notReported)
      : UsageMeter(h, {
          usedShare: usage.cpuUsedShare,
          description: "average across " + describeProcessorCount(system),
          fill: normalFill,
        }),
    h.span("Memory"),
    memory
      ? UsageMeter(h, {
          usedShare: memory.usedShare,
          description: memory.used + " of " + memory.total,
        })
      : h.span(notReported),
    h.span("Disk"),
    disk
      ? UsageMeter(h, {
          usedShare: disk.usedShare,
          purgeableShare: disk.purgeable?.share ?? 0,
          description:
            disk.used +
            " of " +
            disk.total +
            (disk.purgeable ? ", plus " + disk.purgeable.amount + " purgeable" : ""),
        })
      : h.span(notReported),
  );
}

function pairLink<M>(h: Html.H<M>) {
  return h.a
    .attr("href", AppRoute.Pair.href())
    .class(
      "inline-flex min-h-9 items-center justify-center gap-2 rounded-md bg-accent px-3 text-sm font-medium text-accent-ink hover:bg-accent-hover",
    )
    .children(Icon(h, Plus), "Pair a machine");
}

function machineRows<M>(h: Html.H<M>, fleet: Fleet, route: AppRoute, filter: string) {
  const query = filter.trim().toLowerCase();

  const machines = fleet.machines.filter((machine) =>
    [machineLabel(machine), machine.info.hostname].some((name) =>
      name.toLowerCase().includes(query),
    ),
  );

  return h.div
    .class(
      "relative max-h-80 space-y-1 overflow-y-auto px-3 pb-4 md:max-h-[max(12rem,calc(100dvh-16rem))] md:overscroll-contain lg:max-h-[max(12rem,calc(100dvh-11rem))]",
    )
    .children(
      h.p
        .attr("role", "status")
        .class("p-3 text-ink-muted empty:sr-only")
        .children(machines.length === 0 && "No matching machines."),
      machines.map((machine) => {
        const selected = route._tag === "Machine" && route.params.machineId === machine.id;
        const name = machineLabel(machine);

        return h.a
          .key(machine.id)
          .attrs({
            href: AppRoute.Machine.href({ params: { machineId: machine.id } }),
            "aria-current": selected ? "page" : undefined,
            "aria-label": name,
            "aria-describedby": "readings-" + machine.id,
          })
          .class(
            "block space-y-1 rounded-md px-2.5 py-2 text-xs text-ink-muted hover:bg-ink/5 aria-[current=page]:bg-ink/10",
          )
          .children(
            h.div
              .class("flex items-center gap-2 text-sm font-semibold text-ink")
              .children(MachineKindIcon(h, machineKind(machine)), name),
            h.div
              .attr("id", "readings-" + machine.id)
              .class("space-y-1")
              .children(
                ConnectionStatus(h, { machine }),
                h.p(describeHardware(machine)),
                h.p(
                  plural(repositoryCount(fleet, machine), "repository", "repositories") +
                    " · agent " +
                    machine.info.agentVersion,
                ),
                AgentUpdateChip(h, { fleet, machine }),
                readings(h, machine),
              ),
          );
      }),
    );
}

export function MachineList<M>(
  h: Html.H<M>,
  {
    fleet,
    route,
    filter,
    filtered,
  }: {
    fleet: Fleet | null;
    route: AppRoute;
    filter: string;
    filtered: (value: string) => M;
  },
) {
  const populated = fleet !== null && fleet.machines.length > 0;

  if (!populated && route._tag !== "Fleet") {
    return null;
  }

  return h.nav
    .attr("aria-label", "Machines")
    .class(route._tag === "Fleet" ? "" : "hidden md:block")
    .children(
      h.div.class("grid gap-3 p-3").children(
        route._tag !== "Pair" && pairLink(h),
        populated &&
          h.label
            .class(
              "flex min-h-9 items-center gap-2 rounded-md border border-line bg-canvas px-2.5 text-ink-muted focus-within:ring-2 focus-within:ring-accent",
            )
            .children(
              Icon(h, Search),
              h.input
                .class("w-full min-w-0 bg-transparent text-base text-ink outline-none sm:text-sm")
                .attrs({
                  type: "search",
                  "aria-label": "Search machines",
                  placeholder: "Search machines",
                })
                .value(filter)
                .on("input", ({ value }) => filtered(value)),
            ),
      ),
      populated && machineRows(h, fleet, route, filter),
    );
}
