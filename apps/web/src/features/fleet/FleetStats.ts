import { Layer, Option, Schedule, Schema, Sink, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, Query } from "effect/ui";
import { Html } from "effect/ui/html";
import { Cpu, HardDrive, MemoryStick, type IconNode } from "lucide";

import { Gauge } from "#/ui/Gauge.ts";
import { Icon } from "#/ui/Icon.ts";
import { Machine } from "@fleetfrog/protocol/domain/fleet";
import { fleetStats } from "@fleetfrog/protocol/domain/fleetStats";

import { fleetUtilization } from "./fleetUtilization.ts";
import { ShownReadings, WatchedReadings } from "./liveReadings.ts";
import { MachinesOnline } from "./MachinesOnline.ts";
import { percent } from "./systemFormat.ts";

class FleetReadings extends Query.StreamService<FleetReadings>()("web/FleetReadings", {
  args: {},
  success: ShownReadings,
  idleTimeToLive: 0,
}) {
  static readonly layer = this.toLayer(() =>
    WatchedReadings.changes({}).pipe(
      Stream.filter(AsyncResult.isSuccess),
      Stream.map((result) => result.value),
      Stream.aggregateWithin(Sink.last<ShownReadings>(), Schedule.spaced("2 seconds")),
      Stream.filter(Option.isSome),
      Stream.map((latest) => latest.value),
    ),
  ).pipe(Layer.provide(WatchedReadings.layer));
}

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

export const FleetStats = Html.component({
  name: "FleetStats",
  props: Schema.Struct({ machines: Schema.Array(Machine), live: Schema.Boolean }),
  model: Schema.Null,
  message: Schema.Never,
  queries: {
    readings: { query: FleetReadings, args: ({ props }) => (props.live ? {} : undefined) },
  },
})
  .make({
    init: () => null,
    update: () => null,
    view: (h) => {
      const { machines, live } = h.props;

      const stats = fleetStats(
        machines.map(({ info, usage, includeInFleetStats }) => ({
          system: info.system,
          usage,
          includeInFleetStats,
        })),
      );

      const usage = live
        ? fleetUtilization(
            machines,
            AsyncResult.getOrElse(h.queries.readings, () => new Map()),
          )
        : null;

      function figure(
        label: string,
        icon: IconNode,
        reading: typeof stats.cpuCores,
        used: number | null,
        base?: number,
      ) {
        const { total } = reading;
        const size = base && total !== null ? capacity(total, base) : undefined;
        const partial = reading.machines > 0 && reading.machines < stats.machines;

        return h.div
          .class("fleet-stat")
          .children(
            h.dt.children(
              Icon(h, icon),
              label,
              partial &&
                h.small.children(
                  h.span.class("sr-only").children(" reported by "),
                  `${reading.machines} of ${stats.machines}`,
                  h.span.class("sr-only").children(" machines"),
                ),
            ),
            h.dd
              .class("fleet-total")
              .children(
                total === null ? "–" : (size?.value ?? whole.format(total)),
                total !== null &&
                  h.span.children(" " + (size?.unit ?? (total === 1 ? "core" : "cores"))),
              ),
            total !== null &&
              h.dd
                .class("fleet-meter")
                .children(
                  h.span.children(
                    used === null ? "–" : percent.format(used),
                    h.span
                      .class("sr-only")
                      .children(
                        used === null ? "No current reading" : " used by reporting machines",
                      ),
                  ),
                  used !== null && Gauge(h, { share: used, problem: false }),
                ),
          );
      }

      return h.section
        .attr("aria-label", "Fleet stats")
        .class("fleet-stats")
        .children(
          h.dl.children(
            MachinesOnline(h, machines),
            figure("Compute", Cpu, stats.cpuCores, usage?.cpu ?? null),
            figure("Memory", MemoryStick, stats.memoryBytes, usage?.memory ?? null, 1024),
            figure("Disk", HardDrive, stats.diskBytes, usage?.disk ?? null, 1000),
          ),
        );
    },
  })
  .pipe(Component.provide(FleetReadings.layer));
