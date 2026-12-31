import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { HardDrive, TriangleAlert } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { loadedValue } from "#/rpc/keepLoaded.ts";
import { Button } from "#/ui/Button.ts";
import { forwardLink } from "#/ui/forwardLink.ts";
import { Gauge } from "#/ui/Gauge.ts";
import { Icon } from "#/ui/Icon.ts";
import { titleHeading, unclippedBody } from "#/ui/sectionBand.ts";
import { supports } from "@fleetfrog/protocol/domain/agentFeature";
import { diskShare } from "@fleetfrog/protocol/domain/disk";
import { Machine } from "@fleetfrog/protocol/domain/fleet";

import { ReadDiskHistory, refreshDiskHistory } from "./diskHistory.ts";
import { describeDiskPlace } from "./diskNames.ts";
import { diskTrend } from "./diskTrend.ts";
import { currentReadings } from "./fleetView.ts";
import { shownTab } from "./machineTabs.ts";
import {
  describeDiskAmount,
  describeDiskChange,
  describeForecast,
  describeReadingAmount,
  freeSpace,
  percent,
} from "./systemFormat.ts";

import type { Disk } from "@fleetfrog/protocol/domain/disk";

import type { DiskTrend } from "./diskTrend.ts";

const Message = UiSchema.TaggedEnum({ Retried: {} });
type Message = typeof Message.Type;

function trendFigures(h: Html.H<Message>, trend: DiskTrend, problem: boolean) {
  return [
    h.span
      .key("change")
      .class("inline-flex items-center gap-1.5")
      .children(
        trend.addedBytes > 0 &&
          h.span
            .attr("aria-hidden", "true")
            .class(`size-2.5 rounded-xs opacity-45 ${problem ? "bg-danger" : "bg-clean"}`),
        describeDiskChange(trend),
      ),
    trend.daysUntilFull !== null &&
      h.span
        .key("forecast")
        .class("font-medium text-ink")
        .children(describeForecast(trend.daysUntilFull)),
  ];
}

function diskRow(
  h: Html.H<Message>,
  disk: Disk,
  {
    trend,
    problem,
    canUseTrash,
  }: {
    readonly trend: DiskTrend | null;
    readonly problem: boolean;
    readonly canUseTrash: boolean;
  },
) {
  const { label, mountedAt } = describeDiskPlace(disk);
  const share = diskShare(disk) ?? 0;
  const { free, purgeable } = freeSpace(disk);
  const addedShare = Math.min(share, Math.max(0, trend?.addedBytes ?? 0) / disk.totalBytes);

  return h.li
    .key(disk.name)
    .class(
      "grid grid-cols-[minmax(0,1fr)_auto_3.5rem] items-center gap-x-4 gap-y-1.5 px-4 py-3 max-xs:grid-cols-[minmax(0,1fr)_auto_auto] max-xs:gap-x-2 @min-[40rem]:grid-cols-[minmax(0,14rem)_minmax(0,1fr)_9rem_3.5rem]",
    )
    .children(
      h.div
        .class("flex min-w-0 items-center gap-3 max-xs:col-span-3 @min-[40rem]:row-span-2")
        .children(
          Icon(h, HardDrive, "size-5 text-ink-muted"),
          h.div
            .class("min-w-0")
            .children(
              h.p.attr("title", label).class("truncate font-medium").children(label),
              mountedAt !== null &&
                h.p
                  .attrs({ title: mountedAt, dir: "ltr" })
                  .class("truncate text-[0.8125rem] text-ink-muted")
                  .children(mountedAt),
            ),
        ),
      h.span
        .class("@max-[40rem]:order-1 @max-[40rem]:col-span-3")
        .children(Gauge(h, { share, addedShare, problem })),
      h.span
        .class(
          "text-end text-[0.8125rem] text-ink-muted tabular-nums max-xs:col-span-2 max-xs:text-start",
        )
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
      h.p
        .class(
          "order-2 col-span-3 flex flex-wrap items-center gap-x-4 gap-y-0.5 text-[0.8125rem] text-ink-muted tabular-nums @min-[40rem]:col-start-2",
        )
        .children(
          h.span.children(
            `${free} free${purgeable === null ? "" : `, including ${purgeable} macOS can purge`}`,
          ),
          trend && trendFigures(h, trend, problem),
          problem &&
            disk.holdsHome &&
            canUseTrash &&
            forwardLink(h, AppRoute.Trash.href(), "Open Trash"),
        ),
    );
}

export const MachineDisks = Html.component({
  name: "MachineDisks",
  props: Schema.Struct({ machine: Machine }),
  model: Schema.Null,
  message: Message,
  queries: {
    history: {
      query: ReadDiskHistory,
      args: ({ props: { machine } }) =>
        machine.connection._tag === "Online" && machine.usage?.disks.length
          ? { machineId: machine.id }
          : undefined,
    },
  },
})
  .make({
    init: () => null,
    update: { Retried: ($) => $.run(refreshDiskHistory.make({})) },
    view: (h) => {
      const { machine } = h.props;
      const disks = machine.usage?.disks ?? [];
      const { nearlyFullDisks } = currentReadings(machine);
      const result = h.queries.history;
      const history = loadedValue(result) ?? [];

      if (disks.length === 0) {
        return h.text("");
      }

      return h.section.attr("aria-labelledby", "disks-title").children(
        h.div.class(titleHeading).children(
          h.h3
            .attr("id", "disks-title")
            .class("shrink-0 text-base font-semibold")
            .children(disks.length === 1 ? "Disk" : "Disks"),
          disks.length > 1 &&
            h.span
              .class("text-[0.8125rem] text-ink-muted tabular-nums")
              .children(`${describeReadingAmount(machine, "disk")} used`),
          shownTab(machine, "disk") === "disk" &&
            forwardLink(
              h,
              AppRoute.Machine.href({
                params: { machineId: machine.id },
                search: { tab: "disk" },
              }),
              "Show breakdown",
            ),
        ),
        h.ul.class(unclippedBody).children(
          disks.map((disk) =>
            diskRow(h, disk, {
              trend: diskTrend(disk, history),
              problem: nearlyFullDisks.includes(disk),
              canUseTrash: supports(machine, "repositories"),
            }),
          ),
        ),
        AsyncResult.isFailure(result) &&
          !result.waiting &&
          h.div
            .attr("role", "alert")
            .class("mt-2 flex items-center gap-3 text-[0.8125rem] text-ink-muted")
            .children(
              "Unable to load how much disk use has changed.",
              Button(h, { size: "compact", onPress: Message.Retried() }).children("Try again"),
            ),
      );
    },
  })
  .pipe(Component.provide(ReadDiskHistory.layer));
