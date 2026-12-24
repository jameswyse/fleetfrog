import { TriangleAlert } from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { diskShare } from "@fleetfrog/protocol/domain/disk";

import { Gauge } from "./Gauge.ts";
import { sectionTitle } from "./MachineFacts.ts";
import { describeDiskAmount, percent } from "./systemFormat.ts";

import type { Html } from "effect/ui/html";

import type { FleetMachine } from "./fleetView.ts";

export function MachineDisks<M>(
  h: Html.H<M>,
  { machine: { usage }, nearlyFullDisks }: FleetMachine,
) {
  const disks = usage?.disks ?? [];

  return (
    disks.length > 1 &&
    h.section
      .key("disks")
      .attr("aria-labelledby", "disks-title")
      .class("space-y-2")
      .children(
        h.h3.attr("id", "disks-title").class(sectionTitle).children("Disks"),
        h.ul.class("divide-y divide-line rounded-xl border border-line bg-surface").children(
          disks.map((disk) => {
            const share = diskShare(disk) ?? 0;
            const problem = nearlyFullDisks.includes(disk);

            return h.li
              .key(disk.name)
              .class(
                "grid min-h-11 grid-cols-[minmax(0,1fr)_auto_3.5rem] items-center gap-x-4 gap-y-1.5 px-4 py-2.5 @min-[40rem]:grid-cols-[minmax(0,14rem)_minmax(0,1fr)_9rem_3.5rem]",
              )
              .children(
                h.span.attr("title", disk.name).class("truncate font-medium").children(disk.name),
                h.span
                  .class("@max-[40rem]:order-last @max-[40rem]:col-span-3")
                  .children(Gauge(h, { share, problem })),
                h.span
                  .class("text-end text-[0.8125rem] text-ink-muted tabular-nums")
                  .children(describeDiskAmount(disk)),
                h.span
                  .class(
                    "flex items-center justify-end gap-1 font-semibold tabular-nums " +
                      (problem ? "text-danger" : ""),
                  )
                  .children(
                    problem && Icon(h, TriangleAlert, "size-3.5"),
                    percent.format(share),
                    problem && h.span.class("sr-only").children("nearly full"),
                  ),
              );
          }),
        ),
      )
  );
}
