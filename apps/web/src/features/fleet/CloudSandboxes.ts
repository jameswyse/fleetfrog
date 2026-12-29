import { DateTime, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ChevronDown } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { externalLink } from "#/ui/guideLink.ts";
import { Icon } from "#/ui/Icon.ts";
import { plural } from "#/ui/plural.ts";
import { Now, RelativeTime } from "#/ui/RelativeTime.ts";
import { sectionBody } from "#/ui/sectionBand.ts";
import { FleetColumn } from "@fleetfrog/protocol/domain/preferences";
import {
  CloudSandboxesStatus,
  sandboxProviderNames,
  type ConnectedSandboxProvider,
  type SandboxProvider,
  type SandboxReading,
} from "@fleetfrog/protocol/domain/sandbox";

import { dropHeadings, GroupDrag } from "../groups/groupDrag.ts";
import { columnHeading, emptyOverviewCell, overviewGroup } from "../overview/OverviewTable.ts";
import { money } from "../usage/usageLabels.ts";
import { machineColumns } from "./machineTable.ts";
import {
  describeNonRunningSandboxes,
  describeSandboxReading,
  isInactive,
  listSandboxes,
  sandboxGroup,
  sandboxNotice,
} from "./sandboxGroup.ts";
import { jobRow, awakeRow, endedRow, isSandboxColumn, notAwakeRow } from "./sandboxRow.ts";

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

function monthlyCost(
  provider: SandboxProvider,
  { dollars, since }: NonNullable<SandboxReading["thisMonth"]>,
) {
  const name = month.format(DateTime.toDate(since));

  return provider === "fly"
    ? `${money(dollars)} estimated for listed Fly.io Sprites in ${name}`
    : `${money(dollars)} of ${sandboxProviderNames[provider]} machine time in ${name}, at list price`;
}

function failedProvider<M>(h: Html.H<M>, { provider, reading }: ConnectedSandboxProvider) {
  const name = sandboxProviderNames[provider];

  return h.p.key(provider).children(
    ...(reading === null
      ? [`The hub couldn't read ${name}. `]
      : [
          `${name}: ${describeSandboxReading(reading).toLowerCase()} when last read `,
          RelativeTime(h, { key: "read", props: { at: reading.readAt } }),
          ". ",
        ]),
    h.a
      .attr("href", settings[provider])
      .class("font-medium text-accent-text hover:underline")
      .children("Check the connection", h.span.class("sr-only").children(` to ${name}`)),
  );
}

const Fold = Schema.Literals(["ciRunners", "inactive"]);

const Message = UiSchema.TaggedEnum({ ToggledFold: { fold: Fold } });

export const CloudSandboxes = Html.component({
  name: "CloudSandboxes",
  props: Schema.Struct({
    status: CloudSandboxesStatus,
    search: Schema.String,
    narrowed: Schema.Boolean,
    columns: Schema.Array(FleetColumn),
    compact: Schema.Boolean,
    drag: Schema.optionalKey(Schema.NullOr(GroupDrag)),
  }),
  model: Schema.Struct({ ciRunners: Schema.Boolean, inactive: Schema.Boolean }),
  message: Message,
  queries: { now: { query: Now, args: () => ({}) } },
})
  .make({
    init: () => ({ ciRunners: false, inactive: false }),
    update: {
      ToggledFold: ($, { fold }) => $.evolve({ [fold]: !$.model[fold] }),
    },
    view: (h, model) => {
      const { status, search, narrowed, columns, compact } = h.props;
      const { connected, actionsCost } = status;
      const { awake, running, notAwake, ended, total } = listSandboxes(status, search);

      const readings = connected.flatMap(({ reading }) => (reading === null ? [] : [reading]));
      const latest = Math.max(0, ...readings.map(({ readAt }) => DateTime.toEpochMillis(readAt)));
      const now = AsyncResult.getOrElse(h.queries.now, () => latest);

      const showAll = narrowed || search.trim() !== "";

      const ciRunners = awake.filter(({ sandbox }) => sandbox.ciRunner);
      const inactive = notAwake.filter(({ sandbox }) => isInactive(sandbox));

      const shown = showAll
        ? [...awake, ...running, ...notAwake, ...ended]
        : [
            ...awake.filter(({ sandbox }) => !sandbox.ciRunner),
            ...notAwake.filter(({ sandbox }) => !isInactive(sandbox)),
          ];

      const inactiveRows = [...inactive, ...ended];

      const lastKnown = ({ failure, reading }: ConnectedSandboxProvider) =>
        failure === null || reading === null ? now : DateTime.toEpochMillis(reading.readAt);

      const rows = (key: string, items: typeof shown) =>
        items.length > 0 &&
        h.ul
          .key(key)
          .class("border-b border-line")
          .children(
            items.map((item) => {
              if ("job" in item) {
                return jobRow(h, item.job, { columns, compact, now });
              }

              const { from, sandbox } = item;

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
                      since !== undefined &&
                      (sandbox.estimatedEnd === true ||
                        DateTime.isGreaterThanOrEqualTo(sandbox.endedAt, since)),
                  },
                );
              }

              if ("state" in sandbox) {
                return notAwakeRow(h, { from, sandbox }, { columns, compact });
              }

              return awakeRow(h, { from, sandbox }, { columns, compact, now: lastKnown(from) });
            }),
          );

      const fold = (key: typeof Fold.Type, label: string, items: typeof shown, summary = "") => {
        const empty = items.length === 0;
        const expanded = !empty && model[key];

        return [
          h.button
            .key(key)
            .attrs({
              type: "button",
              "aria-expanded": empty ? undefined : expanded ? "true" : "false",
            })
            .disabled(empty)
            .on("click", Message.ToggledFold({ fold: key }))
            .class(
              "flex min-h-11 w-full items-center gap-3 border-b border-line px-4 py-2 text-start text-sm enabled:hover:bg-surface-raised focus-visible:-outline-offset-2 @min-[68rem]:px-6",
            )
            .children(
              Icon(
                h,
                ChevronDown,
                "size-4 shrink-0 text-ink-muted " +
                  (empty ? "invisible" : expanded ? "" : "-rotate-90 rtl:rotate-90"),
              ),
              h.span
                .class("flex flex-wrap items-baseline gap-x-3")
                .children(
                  h.span
                    .class(
                      "font-medium tabular-nums",
                      empty ? "text-ink-muted" : "text-accent-text",
                    )
                    .children(label),
                  summary && h.span.class("text-[0.8125rem] text-ink-muted").children(summary),
                ),
            ),
          expanded && rows(`${key}-rows`, items),
        ];
      };

      const answered = connected.flatMap(({ provider, reading, failure }) =>
        reading === null || failure !== null ? [] : [{ provider, reading }],
      );

      return overviewGroup(h, {
        id: "cloud-sandboxes",
        group: sandboxGroup,
        title: sandboxGroup.name,
        drag: h.props.drag,
        dropAttributes: dropHeadings,
        count: connected.length === 0 && shown.length === 0 ? null : shown.length,
        headings:
          total === 0
            ? []
            : columns.map((name) => {
                const heading = machineColumns.find(({ column }) => column === name);

                return heading !== undefined && isSandboxColumn(name)
                  ? columnHeading(h, heading)
                  : emptyOverviewCell(h, name);
              }),
        content: h.div.class(sectionBody).children(
          rows("main", shown),
          !showAll &&
            (running.length > 0 || connected.some(({ provider }) => provider === "boat")) &&
            fold(
              "ciRunners",
              `${plural(ciRunners.length + running.length, "CI runner")} awake`,
              [...ciRunners, ...running],
              running.length && ciRunners.length
                ? `${ciRunners.length} on Boat, ${running.length} on GitHub`
                : "",
            ),

          !showAll &&
            connected.length > 0 &&
            fold(
              "inactive",
              `${inactiveRows.length} inactive`,
              inactiveRows,
              describeNonRunningSandboxes(
                inactive.map(({ sandbox }) => sandbox),
                ended.length,
                ended.some(({ from }) => from.failure !== null) ? "lastRead" : "current",
              ),
            ),
          (connected.length > 0 || actionsCost !== undefined) &&
            h.div
              .class(
                "flex min-h-11 flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2 text-[0.8125rem] text-ink-muted @min-[68rem]:px-6",
              )
              .children(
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
                        .children(monthlyCost(provider, reading.thisMonth)),
                  ),
                  actionsCost !== undefined &&
                    h.p
                      .attr("data-personal", "")
                      .class("tabular-nums")
                      .children(
                        `${money(actionsCost.dollars)} for GitHub Actions in ${month.format(DateTime.toDate(actionsCost.since))} after discounts, including storage${actionsCost.partial ? " (some accounts unavailable)" : ""}`,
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
