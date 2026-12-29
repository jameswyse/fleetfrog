import { Cpu, HardDrive, MemoryStick, type IconNode } from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { plural } from "#/ui/plural.ts";
import { fleetStats } from "@fleetfrog/protocol/domain/fleetStats";

import { Pond } from "./Pond.ts";

import type { Html } from "effect/ui/html";

import type { Machine } from "@fleetfrog/protocol/domain/fleet";

const whole = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
const decimal = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });

function capacity(total: number, base: number) {
  let amount = total / base ** 2;
  let unit = "MB";

  for (const next of ["GB", "TB", "PB"]) {
    if (amount < base) {
      break;
    }

    amount /= base;
    unit = next;
  }

  const format = amount >= 100 || (unit === "GB" && amount >= 10) ? whole : decimal;

  return { value: format.format(amount), unit };
}

export function FleetStats<M>(
  h: Html.H<M>,
  {
    machines,
    simple,
    animate,
  }: {
    readonly machines: readonly Machine[];
    readonly simple: boolean;
    readonly animate: boolean;
  },
) {
  const stats = fleetStats(
    machines.map(({ info, usage, includeInFleetStats }) => ({
      system: info.system,
      usage,
      includeInFleetStats,
    })),
  );

  const { cpuCores, memoryBytes, diskBytes } = stats;

  const heading =
    machines.length === 0
      ? "No machines"
      : stats.machines === 0
        ? "None included"
        : plural(stats.machines, "machine");

  function figure(
    label: string,
    shortLabel: string,
    icon: IconNode,
    reading: typeof cpuCores,
    base?: number,
  ) {
    const partial = reading.machines !== stats.machines;
    const size = base && reading.total !== null ? capacity(reading.total, base) : undefined;
    const value = reading.total === null ? "–" : (size?.value ?? whole.format(reading.total));

    return h.div
      .class(
        "min-w-0 md:border-s md:border-[color-mix(in_srgb,var(--section)_20%,transparent)] md:ps-4 xl:ps-[min(3.6vw,64px)]",
      )
      .children(
        h.dt
          .class(
            "flex items-center gap-1 text-xs leading-[1.0625rem] font-medium @max-[15rem]:leading-tight md:gap-1.5 md:text-sm max-[365px]:text-[.6875rem]",
          )
          .children(
            Icon(h, icon, "size-4.5 text-(--section) max-xl:hidden"),
            partial ? h.span.class("max-lg:sr-only").children(label) : label,
            partial && h.span.attr("aria-hidden", "true").class("lg:hidden").children(shortLabel),
            partial &&
              h.span
                .class("text-[.625rem] font-normal text-ink-muted md:text-xs")
                .attrs({
                  title: `Reported by ${reading.machines} of ${plural(stats.machines, "machine")}`,
                })
                .children(
                  h.span.class("sr-only").children(" reported by "),
                  h.span.children(`${reading.machines} of ${stats.machines}`),
                  h.span.class("sr-only").children(stats.machines === 1 ? " machine" : " machines"),
                ),
          ),
        h.dd
          .class(
            "mt-1 text-[clamp(1.3125rem,7vw,2.125rem)] leading-[1.07] font-semibold tracking-[-.055em] whitespace-nowrap tabular-nums md:mt-1.5 md:text-[clamp(2rem,3.45vw,3.375rem)]",
          )
          .children(
            value.length > 4 ? h.span.class("text-[.9em]").children(value) : value,
            size &&
              h.span.class("ms-[.2em] text-[.5em] font-medium tracking-tight").children(size.unit),
          ),
      );
  }

  return h.section
    .attr("aria-label", "Fleet stats")
    .class(
      "fleet-stats @container relative isolate overflow-hidden rounded-xl border border-line p-4 max-[365px]:px-2.5 md:flex md:min-h-[140px] md:items-center md:gap-[2vw] md:p-6 md:pe-[min(21vw,345px)] lg:ps-8",
      !simple && animate && "pond-entrance",
    )
    .children(
      !simple &&
        h.h2
          .class(
            "flex min-h-[38px] items-center text-[clamp(1rem,4.7vw,1.125rem)] font-semibold tracking-tight @min-[15rem]:whitespace-nowrap text-(--section) md:min-w-[7.5em] md:text-[clamp(1.125rem,1.55vw,1.5rem)]",
          )
          .children(heading),
      h.dl
        .class("grid flex-1 @min-[15rem]:grid-cols-3 max-md:gap-1.5", !simple && "max-md:mt-4")
        .children(
          figure("CPU cores", "CPU", Cpu, cpuCores),
          figure("Memory", "RAM", MemoryStick, memoryBytes, 1024),
          figure("Disk space", "Disk", HardDrive, diskBytes, 1000),
        ),
      !simple && Pond(h),
    );
}
