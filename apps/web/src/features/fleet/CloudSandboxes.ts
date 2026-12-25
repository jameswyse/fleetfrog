import { DateTime, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { externalLink } from "#/ui/guideLink.ts";
import { Now, RelativeTime } from "#/ui/RelativeTime.ts";
import { sectionBody } from "#/ui/sectionBand.ts";
import { AwakeSandbox, BoatStatus, EndedSandbox } from "@fleetfrog/protocol/domain/boat";
import { FleetColumn } from "@fleetfrog/protocol/domain/preferences";

import { columnHeading, emptyOverviewCell, overviewGroup } from "../overview/OverviewTable.ts";
import { money } from "../usage/usageLabels.ts";
import { machineColumns } from "./machineTable.ts";
import { describeAwake, sandboxGroup } from "./sandboxGroup.ts";
import { awakeRow, endedRow } from "./sandboxRow.ts";

const sandboxesOnBoat = "https://boat.dev/dashboard?tab=sandboxes";
const month = new Intl.DateTimeFormat(undefined, { month: "long", timeZone: "UTC" });

const fewestRows = 5;
const mostRows = 10;

const columnsForMachinesOnly: ReadonlySet<FleetColumn> = new Set([
  "network",
  "temperature",
  "repositories",
]);

const Message = UiSchema.TaggedEnum({ ToggledAll: {} });

export const CloudSandboxes = Html.component({
  name: "CloudSandboxes",
  props: Schema.Struct({
    status: BoatStatus,
    awake: Schema.Array(AwakeSandbox),
    ended: Schema.Array(EndedSandbox),
    narrowed: Schema.Boolean,
    columns: Schema.Array(FleetColumn),
    compact: Schema.Boolean,
  }),
  model: Schema.Struct({ all: Schema.Boolean }),
  message: Message,
  queries: { now: { query: Now, args: () => ({}) } },
})
  .make({
    init: () => ({ all: false }),
    update: { ToggledAll: ($) => $.set({ all: !$.model.all }) },
    view: (h, { all }) => {
      const {
        awake,
        ended,
        narrowed,
        columns,
        compact,
        status: { reading, failure },
      } = h.props;

      const awakeCount = reading?.awake.length ?? 0;
      const endedCount = reading?.ended.length ?? 0;

      const counted = [
        describeAwake(awakeCount),
        endedCount > 0 && `${endedCount} ended in the last 24 hours`,
      ]
        .filter((part) => part !== false)
        .join(", ");

      const total = awake.length + ended.length;
      const most = Math.max(fewestRows, Math.min(mostRows, awake.length));
      const shown = all || narrowed ? total : most;

      const readAt = reading === null ? 0 : DateTime.toEpochMillis(reading.readAt);

      const now = AsyncResult.getOrElse(h.queries.now, () => readAt);
      const lastKnownAwake = failure === null ? now : readAt;

      return overviewGroup(h, {
        id: "cloud-sandboxes",
        group: sandboxGroup,
        title: sandboxGroup.name,
        count: awakeCount,
        headings:
          total === 0
            ? []
            : machineColumns.flatMap((column) =>
                columns.includes(column.column)
                  ? [
                      columnsForMachinesOnly.has(column.column)
                        ? emptyOverviewCell(h, column.column)
                        : columnHeading(h, column),
                    ]
                  : [],
              ),
        content: h.div.class(sectionBody).children(
          total > 0 &&
            h.ul.class("border-b border-line").children(
              awake
                .slice(0, shown)
                .map((sandbox) => awakeRow(h, sandbox, { columns, compact, now: lastKnownAwake })),
              ended.slice(0, Math.max(0, shown - awake.length)).map((sandbox) =>
                endedRow(h, sandbox, {
                  columns,
                  compact,
                  now,
                  endedThisMonth:
                    reading !== null &&
                    DateTime.isGreaterThanOrEqualTo(sandbox.endedAt, reading.monthStart),
                }),
              ),
            ),
          h.div
            .class(
              "flex min-h-11 flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2 text-[0.8125rem] text-ink-muted @min-[68rem]:px-6",
            )
            .children(
              total > most &&
                !narrowed &&
                h.button
                  .attr("type", "button")
                  .on("click", Message.ToggledAll())
                  .class("min-h-6 font-medium text-accent-text hover:underline")
                  .children(
                    all ? "Show fewer" : `Show all ${total}`,
                    h.span.class("sr-only").children(" sandboxes"),
                  ),
              h.p.children(
                reading === null
                  ? "The hub couldn't read them from Boat."
                  : failure === null
                    ? counted
                    : [
                        `${counted} when last read `,
                        RelativeTime(h, { key: "read", props: { at: reading.readAt } }),
                      ],
              ),
              reading !== null &&
                h.p
                  .class("tabular-nums sm:ms-auto")
                  .children(
                    `${money(reading.dollarsThisMonth)} of machine time in ${month.format(DateTime.toDate(reading.monthStart))}, at list price`,
                  ),
              failure === null
                ? externalLink(h, "Open Boat", sandboxesOnBoat)
                : h.a
                    .attr("href", AppRoute.BoatSettings.href())
                    .class("font-medium text-accent-text hover:underline")
                    .children("Check the connection"),
            ),
        ),
      });
    },
  })
  .pipe(Component.provide(Now.layer));
