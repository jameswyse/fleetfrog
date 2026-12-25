import { DateTime, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { externalLink } from "#/ui/guideLink.ts";
import { Now, RelativeTime } from "#/ui/RelativeTime.ts";
import { sectionBody } from "#/ui/sectionBand.ts";
import { FleetColumn } from "@fleetfrog/protocol/domain/preferences";
import {
  CloudSandboxesStatus,
  sandboxProviderNames,
  type ConnectedSandboxProvider,
  type SandboxProvider,
} from "@fleetfrog/protocol/domain/sandbox";

import { columnHeading, emptyOverviewCell, overviewGroup } from "../overview/OverviewTable.ts";
import { money } from "../usage/usageLabels.ts";
import { machineColumns } from "./machineTable.ts";
import { countSandboxes, listSandboxes, sandboxGroup } from "./sandboxGroup.ts";
import { awakeRow, endedRow, isSandboxColumn, notAwakeRow } from "./sandboxRow.ts";

const dashboards = {
  boat: "https://boat.dev/dashboard?tab=sandboxes",
  exeDev: "https://exe.dev/vms",
} satisfies Record<SandboxProvider, string>;

const settings = {
  boat: AppRoute.BoatSettings.href(),
  exeDev: AppRoute.ExeDevSettings.href(),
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

const Message = UiSchema.TaggedEnum({ ToggledAll: {} });

export const CloudSandboxes = Html.component({
  name: "CloudSandboxes",
  props: Schema.Struct({
    status: CloudSandboxesStatus,
    search: Schema.String,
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
      const { status, search, narrowed, columns, compact } = h.props;
      const { connected } = status;
      const { awake, notAwake, ended, total } = listSandboxes(status, search);

      const most = Math.max(fewestRows, Math.min(mostRows, awake.length));
      const shown = all || narrowed ? total : most;

      const readings = connected.flatMap(({ reading }) => (reading === null ? [] : [reading]));
      const latest = Math.max(0, ...readings.map(({ readAt }) => DateTime.toEpochMillis(readAt)));
      const now = AsyncResult.getOrElse(h.queries.now, () => latest);

      const lastKnown = ({ failure, reading }: ConnectedSandboxProvider) =>
        failure === null || reading === null ? now : DateTime.toEpochMillis(reading.readAt);

      const rows = [
        ...awake.map(
          (listed) => () => awakeRow(h, listed, { columns, compact, now: lastKnown(listed.from) }),
        ),
        ...notAwake.map((listed) => () => notAwakeRow(h, listed, { columns, compact })),
        ...ended.map((listed) => () => {
          const since = listed.from.reading?.thisMonth?.since;

          return endedRow(h, listed, {
            columns,
            compact,
            now,
            endedThisMonth:
              since !== undefined && DateTime.isGreaterThanOrEqualTo(listed.sandbox.endedAt, since),
          });
        }),
      ];

      const failed = connected.filter(({ failure }) => failure !== null);

      const answered = connected.flatMap(({ provider, reading, failure }) =>
        reading === null || failure !== null ? [] : [{ provider, reading }],
      );

      return overviewGroup(h, {
        id: "cloud-sandboxes",
        group: sandboxGroup,
        title: sandboxGroup.name,
        count: listSandboxes(status).awake.length,
        headings:
          total === 0
            ? []
            : machineColumns.flatMap((column) =>
                columns.includes(column.column)
                  ? [
                      isSandboxColumn(column.column)
                        ? columnHeading(h, column)
                        : emptyOverviewCell(h, column.column),
                    ]
                  : [],
              ),
        content: h.div.class(sectionBody).children(
          h.p
            .attr("role", "status")
            .class("sr-only")
            .children(
              failed
                .map(({ provider }) => `The hub can't read ${sandboxProviderNames[provider]}.`)
                .join(" "),
            ),
          total > 0 &&
            h.ul.class("border-b border-line").children(rows.slice(0, shown).map((row) => row())),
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
              ...(failed.length > 0
                ? answered.map(({ provider, reading }) =>
                    h.p
                      .key(provider)
                      .children(
                        `${sandboxProviderNames[provider]}: ${countSandboxes([reading]).toLowerCase()}`,
                      ),
                  )
                : [
                    answered.length > 0 &&
                      h.p.children(countSandboxes(answered.map(({ reading }) => reading))),
                  ]),
              failed.map((provider) => failedProvider(h, provider)),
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
