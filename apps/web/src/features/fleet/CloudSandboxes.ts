import { DateTime, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ChevronDown } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { externalLink } from "#/ui/guideLink.ts";
import { Icon } from "#/ui/Icon.ts";
import { Now, RelativeTime } from "#/ui/RelativeTime.ts";
import { sectionBody } from "#/ui/sectionBand.ts";
import { FleetColumn, type FleetView } from "@fleetfrog/protocol/domain/preferences";
import {
  CloudSandboxesStatus,
  sandboxProviderNames,
  type ConnectedSandboxProvider,
  type SandboxProvider,
} from "@fleetfrog/protocol/domain/sandbox";

import { inColumnOrder, shownColumns } from "../overview/columnOrder.ts";
import { columnHeading, emptyOverviewCell, overviewGroup } from "../overview/OverviewTable.ts";
import { money } from "../usage/usageLabels.ts";
import { machineColumns } from "./machineTable.ts";
import {
  countSandboxes,
  hasSandboxes,
  listSandboxes,
  sandboxGroup,
  sandboxNotice,
} from "./sandboxGroup.ts";
import { awakeRow, endedRow, isSandboxColumn, notAwakeRow } from "./sandboxRow.ts";

const dashboards = {
  boat: "https://boat.dev/dashboard?tab=sandboxes",
  exeDev: "https://exe.dev/vms",
  fly: "https://fly.io/dashboard",
} satisfies Record<SandboxProvider, string>;

const settings = {
  boat: AppRoute.BoatSettings.href(),
  exeDev: AppRoute.ExeDevSettings.href(),
  fly: AppRoute.FlySettings.href(),
} satisfies Record<SandboxProvider, string>;

const month = new Intl.DateTimeFormat(undefined, { month: "long", timeZone: "UTC" });

const fewestRows = 5;
const mostRows = 10;

function failedProvider<M>(h: Html.H<M>, { provider, reading }: ConnectedSandboxProvider) {
  const name = sandboxProviderNames[provider];

  return h.p.key(provider).children(
    ...(reading === null
      ? [`The hub couldn't read ${name}. `]
      : [
          `${name}: ${countSandboxes([reading]).toLowerCase()} when last read `,
          RelativeTime(h, { key: "read", props: { at: reading.readAt } }),
          ". ",
        ]),
    h.a
      .attr("href", settings[provider])
      .class("font-medium text-accent-text hover:underline")
      .children("Check the connection", h.span.class("sr-only").children(` to ${name}`)),
  );
}

const Message = UiSchema.TaggedEnum({
  ToggledAll: {},
  ToggledRunners: {},
});

export function sandboxColumns(view: FleetView, offers: (column: FleetColumn) => boolean) {
  return shownColumns(machineColumns, view).flatMap(({ column }) =>
    column !== "repositories" || offers(column) ? [column] : [],
  );
}

export const CloudSandboxes = Html.component({
  name: "CloudSandboxes",
  props: Schema.Struct({
    status: CloudSandboxesStatus,
    search: Schema.String,
    narrowed: Schema.Boolean,
    columns: Schema.Array(FleetColumn),
    compact: Schema.Boolean,
  }),
  model: Schema.Struct({ all: Schema.Boolean, runners: Schema.Boolean }),
  message: Message,
  queries: { now: { query: Now, args: () => ({}) } },
})
  .make({
    init: () => ({ all: false, runners: false }),
    update: {
      ToggledAll: ($) => $.evolve({ all: !$.model.all }),
      ToggledRunners: ($) => $.evolve({ runners: !$.model.runners }),
    },
    view: (h, model) => {
      const { status, search, narrowed, columns, compact } = h.props;
      const { connected } = status;
      const { awake, notAwake, ended, total } = listSandboxes(status, search);

      const listed = [...awake, ...notAwake, ...ended];
      const searching = search.trim() !== "";

      const { ordinary = [], runners = [] } = Object.groupBy(listed, ({ sandbox }) =>
        !searching && sandbox.ciRunner ? "runners" : "ordinary",
      );

      const running = awake.filter(({ sandbox }) => sandbox.ciRunner).length;
      const most = Math.max(fewestRows, Math.min(mostRows, awake.length - running));
      const shown = model.all || narrowed || searching ? ordinary : ordinary.slice(0, most);

      const readings = connected.flatMap(({ reading }) => (reading === null ? [] : [reading]));
      const latest = Math.max(0, ...readings.map(({ readAt }) => DateTime.toEpochMillis(readAt)));
      const now = AsyncResult.getOrElse(h.queries.now, () => latest);

      const lastKnown = ({ failure, reading }: ConnectedSandboxProvider) =>
        failure === null || reading === null ? now : DateTime.toEpochMillis(reading.readAt);

      const rows = (items: typeof listed) =>
        items.length > 0 &&
        h.ul.class("border-b border-line").children(
          items.map(({ from, sandbox }) => {
            if ("endedAt" in sandbox) {
              const since = from.reading?.thisMonth?.since;

              return endedRow(
                h,
                { from, sandbox },
                {
                  columns,
                  compact,
                  now,
                  endedThisMonth:
                    since !== undefined && DateTime.isGreaterThanOrEqualTo(sandbox.endedAt, since),
                },
              );
            }

            if ("state" in sandbox) {
              return notAwakeRow(h, { from, sandbox }, { columns, compact });
            }

            return awakeRow(h, { from, sandbox }, { columns, compact, now: lastKnown(from) });
          }),
        );

      const failed = connected.some(({ failure }) => failure !== null);

      const answered = connected.flatMap(({ provider, reading, failure }) =>
        reading === null || failure !== null ? [] : [{ provider, reading }],
      );

      const populated = answered.filter(({ reading }) => hasSandboxes(reading));

      return overviewGroup(h, {
        id: "cloud-sandboxes",
        group: sandboxGroup,
        title: sandboxGroup.name,
        count: listSandboxes(status).awake.length,
        headings:
          total === 0
            ? []
            : inColumnOrder(machineColumns, columns).flatMap((column) =>
                columns.includes(column.column)
                  ? [
                      isSandboxColumn(column.column)
                        ? columnHeading(h, column)
                        : emptyOverviewCell(h, column.column),
                    ]
                  : [],
              ),
        content: h.div.class(sectionBody).children(
          rows(shown),
          runners.length > 0 &&
            h.button
              .key("ci-runners")
              .attrs({ type: "button", "aria-expanded": model.runners ? "true" : "false" })
              .on("click", Message.ToggledRunners())
              .class(
                "flex min-h-11 w-full flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-4 py-2 text-start text-sm hover:bg-surface-raised focus-visible:-outline-offset-2 @min-[68rem]:px-6",
              )
              .children(
                Icon(
                  h,
                  ChevronDown,
                  "size-4 text-ink-muted " + (model.runners ? "" : "-rotate-90"),
                ),
                h.span.class("font-medium text-accent-text").children("Boat CI runners"),
                h.span
                  .class("text-[0.8125rem] text-ink-muted tabular-nums")
                  .children(`${running} awake · ${runners.length - running} ended`),
              ),
          model.runners && rows(runners),
          h.div
            .class(
              "flex min-h-11 flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2 text-[0.8125rem] text-ink-muted @min-[68rem]:px-6",
            )
            .children(
              ordinary.length > most &&
                !narrowed &&
                !searching &&
                h.button
                  .attr("type", "button")
                  .on("click", Message.ToggledAll())
                  .class("min-h-6 font-medium text-accent-text hover:underline")
                  .children(
                    model.all ? "Show fewer" : `Show all ${ordinary.length}`,
                    h.span.class("sr-only").children(" sandboxes"),
                  ),
              ...(failed
                ? populated.map(({ provider, reading }) =>
                    h.p
                      .key(provider)
                      .children(
                        `${sandboxProviderNames[provider]}: ${countSandboxes([reading]).toLowerCase()}`,
                      ),
                  )
                : [
                    populated.length > 0 &&
                      h.p.children(countSandboxes(populated.map(({ reading }) => reading))),
                  ]),
              connected.map((from) => {
                if (from.failure !== null) {
                  return failedProvider(h, from);
                }

                const notice = sandboxNotice(from);

                return notice !== null && h.p.key(from.provider).children(notice);
              }),
              h.div.class("flex flex-wrap items-center gap-x-4 gap-y-1 sm:ms-auto").children(
                connected.map(
                  ({ provider, reading }) =>
                    reading !== null &&
                    reading.thisMonth !== null &&
                    h.p
                      .key(provider)
                      .class("tabular-nums")
                      .children(
                        `${money(reading.thisMonth.dollars)} of ${sandboxProviderNames[provider]} machine time in ${month.format(DateTime.toDate(reading.thisMonth.since))}, at list price`,
                      ),
                ),
                answered.map(({ provider }) =>
                  externalLink(h, `Open ${sandboxProviderNames[provider]}`, dashboards[provider]),
                ),
              ),
            ),
        ),
      });
    },
  })
  .pipe(Component.provide(Now.layer));
