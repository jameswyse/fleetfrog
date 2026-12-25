import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { agentNames } from "#/ui/agentNames.ts";
import { dateAndTime } from "#/ui/dateFormats.ts";
import { formatShortDuration } from "#/ui/formatDuration.ts";
import { MachineLabel, type PicturedMachine } from "#/ui/machineIcons/MachineLabel.ts";
import { plural } from "#/ui/plural.ts";

import { providersOn } from "../otherProviders.ts";
import { startedCount } from "../sessionRow.ts";
import { chevron } from "../SessionSteps.ts";
import { machineName, sessionTitle } from "../sessionsView.ts";
import { clockTicks } from "./axisTicks.ts";
import { BriefCost } from "./BriefCost.ts";
import { lengthOf } from "./sessionGroups.ts";
import { columns, deepestIndent, indents, lane, timeAxis } from "./timelineLanes.ts";
import { evenScale } from "./timeScale.ts";
import { covered } from "./timeSplit.ts";

import type { ListedSession, SessionId } from "@fleetfrog/protocol/domain/history";

import type { OpenedFrom } from "../../projects/openedFrom.ts";
import type { SessionPlaces } from "../sessionsView.ts";
import type { DatedGroup, Period, SessionGroup, SessionRow } from "./sessionGroups.ts";

export const sessionName = Html.ref("Started session", "a");

const exactTimes = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit",
});

const listed = new Intl.ListFormat(undefined, { type: "conjunction" });

const sessionRow = "relative min-h-9 border-b border-line py-1.5 last:border-b-0 ";
const nameCell = "min-w-0 text-start font-normal @max-timeline:col-span-full";
const numberCell = "text-end whitespace-nowrap tabular-nums ";
const durationCell = numberCell + "max-xs:text-start max-xs:whitespace-normal";
const whereLine = "block truncate text-xs text-ink-muted";

function describeGroup(group: SessionGroup) {
  const { sessions } = group;
  const machines = new Set(sessions.map(({ session }) => session.machine)).size;
  const count = plural(sessions.length, "session");
  const spread = machines > 1 ? `${count} on ${machines} machines` : count;

  if (group.kind === "undated" || group.mostAtOnce === null || sessions.length === 1) {
    return spread;
  }

  return group.mostAtOnce === 1
    ? `${spread}, one at a time`
    : `${spread}, up to ${group.mostAtOnce} at once`;
}

function groupHeading<M>(h: Html.H<M>, group: SessionGroup) {
  const length = group.kind === "dated" ? lengthOf(group) : null;

  return h.tr
    .key("heading")
    .attr("role", "row")
    .class(columns + "border-b border-line bg-surface-raised py-2")
    .children(
      h.th
        .attrs({ role: "rowheader", scope: "rowgroup", colspan: "4", "aria-colspan": "4" })
        .class("col-span-full grid grid-cols-subgrid items-end text-start font-normal")
        .children(
          h.div
            .class("min-w-0 @max-timeline:col-span-full")
            .children(
              h.span
                .class("block font-medium tabular-nums")
                .children(
                  group.kind === "dated"
                    ? dateAndTime.formatRange(group.start, group.end)
                    : "Start time unknown",
                ),
              " ",
              h.span
                .class("block text-xs text-ink-muted tabular-nums")
                .children(describeGroup(group)),
            ),
          group.kind === "dated" &&
            length !== null &&
            h.div
              .class("text-xs @max-timeline:hidden")
              .children(timeAxis(h, clockTicks(group.start, length), evenScale(length))),
        ),
    );
}

function describeTimes(periods: ReadonlyArray<Period>) {
  return listed.format(periods.map(({ start, end }) => exactTimes.formatRange(start, end)));
}

const leastGap = 0.004;

function joinedWithin(periods: ReadonlyArray<Period>, gap: number) {
  const joined: Period[] = [];

  for (const period of periods) {
    const latest = joined.at(-1);

    if (latest !== undefined && period.start - latest.end <= gap) {
      joined[joined.length - 1] = { ...latest, end: Math.max(latest.end, period.end) };
    } else {
      joined.push(period);
    }
  }

  return joined;
}

function laneCell<M>(
  h: Html.H<M>,
  group: SessionGroup,
  { periods, drawn }: Record<"periods" | "drawn", ReadonlyArray<Period>>,
  color: string,
) {
  const origin = group.kind === "dated" ? group.start : 0;
  const length = group.kind === "dated" ? lengthOf(group) : null;

  return h.td
    .attr("role", "cell")
    .class("max-xs:col-span-full")
    .children(
      h.span.class("sr-only").children(describeTimes(periods)),
      lane(
        h,
        joinedWithin(drawn, (length ?? 0) * leastGap).map(({ start, end }) => ({
          start: start - origin,
          end: end - origin,
        })),
        { scale: length === null ? null : evenScale(length), color },
      ),
    );
}

const unknown = <M>(h: Html.H<M>) => h.span.class("text-ink-muted").children("Unknown");

interface Shown {
  readonly places: SessionPlaces;
  readonly icons: ReadonlyArray<PicturedMachine>;
  readonly within: OpenedFrom;
}

interface Opening<M> {
  readonly nests: boolean;
  readonly isOpen: (session: typeof SessionId.Type) => boolean;
  readonly onToggle: (session: typeof SessionId.Type) => M;
}

function pictured<M>(h: Html.H<M>, { places, icons }: Shown, key: string, machine: string) {
  return MachineLabel(h, {
    key,
    id: machine,
    name: machineName(places, machine),
    machines: icons,
  });
}

function ownRow<M>(
  h: Html.H<M>,
  group: DatedGroup,
  { tool, machine }: Pick<ListedSession, "tool" | "machine">,
  options: Shown,
) {
  const { working, worked } = group;

  return h.tr
    .key("this session")
    .attrs({ role: "row", title: describeTimes(working) || undefined })
    .class(columns + sessionRow)
    .children(
      h.th
        .attrs({ role: "rowheader", scope: "row" })
        .class(nameCell)
        .children(
          h.span.class("block font-medium").children("This session"),
          " ",
          h.span
            .class(whereLine)
            .children(agentNames[tool], " on ", pictured(h, options, "own", machine)),
        ),
      laneCell(h, group, { periods: working, drawn: working }, "fill-ink-muted stroke-ink-muted"),
      h.td
        .attr("role", "cell")
        .class(durationCell)
        .children(
          worked === null
            ? unknown(h)
            : worked === 0
              ? "Idle"
              : [h.span.class("sr-only").children("Worked "), formatShortDuration(worked)],
        ),
      h.td.attr("role", "cell"),
    );
}

function startedRow<M>(
  h: Html.H<M>,
  group: SessionGroup,
  { row: { session: started, period: ran, working }, level }: SessionRow,
  { nests, isOpen, onToggle, ...options }: Shown & Opening<M>,
) {
  const { session, tool, machine, kind, started: count, cost } = started;
  const title = sessionTitle(started);
  const time = working === null ? ran && lengthOf(ran) : covered(working) || null;
  const periods = ran === null ? [] : [ran];
  const provider = kind === "subagent" ? `${agentNames[tool]} subagent` : agentNames[tool];
  const params = { session };

  return h.tr
    .key(session)
    .attrs({ role: "row", title: describeTimes(periods) || undefined })
    .class(columns + sessionRow + "hover:bg-surface-raised")
    .children(
      h.th
        .attrs({ role: "rowheader", scope: "row" })
        .class(nameCell + " flex gap-1.5 " + (indents[level - 1] ?? deepestIndent))
        .children(
          count > 0
            ? h.button
                .attrs({
                  type: "button",
                  "aria-expanded": isOpen(session) ? "true" : "false",
                  "aria-label": `${plural(count, "session")} started by ${title}`,
                })
                .on("click", onToggle(session))
                .class(
                  "relative z-[1] -mx-1 grid size-8 shrink-0 scroll-mt-32 scroll-mb-4 place-items-center rounded text-ink-muted hover:bg-fill-hover hover:text-ink",
                )
                .children(chevron(h, isOpen(session)))
            : nests && h.span.class("w-6 shrink-0"),
          h.div.class("min-w-0 flex-1").children(
            level > 1 && h.span.class("sr-only").children(`Level ${level}: `),
            h.span.class("flex min-w-0 items-baseline gap-2").children(
              h.a
                .ref(sessionName.at(session))
                .attrs({
                  href: AppRoute.Session.href({
                    params,
                    search: { ...options.within, view: "timeline" },
                  }),
                  dir: "auto",
                })
                .class(
                  "min-w-0 scroll-mt-32 scroll-mb-4 truncate font-medium after:absolute after:inset-0 focus-visible:outline-0 focus-visible:after:rounded-sm focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-ink",
                )
                .children(title),
              " ",
              count > 0 &&
                h.span
                  .class("shrink-0 text-xs text-ink-muted tabular-nums")
                  .children(startedCount(count)),
            ),
            " ",
            h.span.class(whereLine).children(
              providersOn(h, started, {
                provider,
                machine: pictured(h, options, session, machine),
              }),
            ),
          ),
        ),
      laneCell(h, group, { periods, drawn: working ?? periods }, "fill-chart-2 stroke-chart-2"),
      h.td
        .attr("role", "cell")
        .class(durationCell)
        .children(
          time === null
            ? unknown(h)
            : [
                h.span.class("sr-only").children(working === null ? "Lasted " : "Worked "),
                formatShortDuration(time),
              ],
        ),
      h.td
        .attr("role", "cell")
        .class(numberCell + "text-ink-muted")
        .children(BriefCost(h, cost)),
    );
}

export function startedTable<M>(
  h: Html.H<M>,
  {
    groups,
    limit,
    own,
    ...options
  }: Shown &
    Opening<M> & {
      readonly groups: ReadonlyArray<{
        readonly group: SessionGroup;
        readonly rows: ReadonlyArray<SessionRow>;
      }>;
      readonly limit: number;
      readonly own: Pick<ListedSession, "tool" | "machine">;
    },
) {
  let room = limit;

  return h.table
    .key("sessions")
    .attr("role", "table")
    .class("block overflow-hidden rounded-lg border border-line bg-surface text-[0.8125rem]")
    .children(
      h.caption.class("sr-only").children("Sessions started here, earliest first"),
      h.thead
        .attr("role", "rowgroup")
        .class("block")
        .children(
          h.tr
            .attr("role", "row")
            .class(
              columns +
                "min-h-9 border-b border-line text-xs text-ink-muted @max-timeline:sr-only [&_th]:font-medium",
            )
            .children(
              [
                { label: "Session", look: "text-start" },
                { label: "When it ran", look: "text-start" },
                { label: "Time", look: "text-end" },
                { label: "Cost", look: "text-end" },
              ].map(({ label, look }) =>
                h.th
                  .key(label)
                  .attrs({ role: "columnheader", scope: "col" })
                  .class(look)
                  .children(label),
              ),
            ),
        ),
      groups.map(({ group, rows }) => {
        const shown = rows.slice(0, room);
        room -= shown.length;

        return (
          shown.length > 0 &&
          h.tbody
            .key(shown[0]?.row.session.session ?? "")
            .attr("role", "rowgroup")
            .class("block border-line not-last:border-b")
            .children(
              groupHeading(h, group),
              group.kind === "dated" && ownRow(h, group, own, options),
              shown.map((row) => startedRow(h, group, row, options)),
            )
        );
      }),
    );
}
