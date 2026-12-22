import { Schema } from "effect";

import { agentNames } from "#/ui/agentNames.ts";
import { Select } from "#/ui/Select.ts";
import { CalendarDay } from "@fleetfrog/protocol/domain/calendarDay";
import { HistoryTool, ProjectId } from "@fleetfrog/protocol/domain/history";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import {
  FilterMenu,
  menuCheck,
  menuDivider,
  menuLegend,
  menuRow,
  toggled,
} from "../overview/overviewMenus.ts";
import { formatDate, SessionPeriod } from "./sessionDates.ts";
import { filterCount, machineName, projectOf } from "./sessionsView.ts";

import type { Renderer } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { FacetOption, SessionCounted, SessionPlaces, SessionSearch } from "./sessionsView.ts";

export type SessionFacets = Omit<SessionSearch, "group">;

export const noFacets = {
  projects: undefined,
  machines: undefined,
  agents: undefined,
  period: undefined,
  from: undefined,
  to: undefined,
} satisfies Record<keyof SessionFacets, undefined>;

export const FacetPatch = Schema.Struct({
  projects: Schema.optional(Schema.Array(Schema.NullOr(ProjectId))),
  machines: Schema.optional(Schema.Array(MachineId)),
  agents: Schema.optional(Schema.Array(HistoryTool)),
  period: Schema.optional(SessionPeriod),
  from: Schema.optional(CalendarDay),
  to: Schema.optional(CalendarDay),
});
export type FacetPatch = typeof FacetPatch.Type;

export const periodNames = {
  today: "Today",
  week: "Last 7 days",
  month: "Last 30 days",
} satisfies Record<SessionPeriod, string>;

const searchableProjects = 8;

const dateInput =
  "mt-1 block min-h-9 w-full rounded-md border border-line bg-surface px-2 text-base sm:text-sm";

export function listOrNothing<Item>(items: ReadonlyArray<Item>) {
  return items.length > 0 ? items : undefined;
}

export function sessionFilterMenu<M>(
  h: Html.H<M>,
  options: {
    readonly search: SessionSearch;
    readonly counts: SessionCounted;
    readonly open: boolean;
    readonly find: string;
    readonly triggerRef: Renderer.Ref<HTMLButtonElement>;
    readonly onOpenChange: (open: boolean) => M;
    readonly onFind: (find: string) => M;
    readonly onChange: (patch: FacetPatch) => M;
  },
) {
  const { search, counts, open, find, triggerRef, onOpenChange, onFind, onChange } = options;
  const { period } = search;

  const checks = <Value extends string | null>(
    facets: ReadonlyArray<FacetOption<Value>>,
    active: ReadonlyArray<Value> | undefined,
    change: (next: ReadonlyArray<Value> | undefined) => FacetPatch,
  ) =>
    facets.map(({ value, label, count }) =>
      menuCheck(h, {
        id: value ?? "none",
        label,
        count,
        checked: active?.includes(value) ?? false,
        onChange: (checked) =>
          onChange(change(listOrNothing(toggled(active ?? [], value, checked)))),
      }),
    );

  const wanted = find.trim().toLowerCase();

  const projects = counts.projects.filter(({ label }) => label.toLowerCase().includes(wanted));

  const date = (
    label: string,
    value: string | undefined,
    limits: { readonly min?: string | undefined; readonly max?: string | undefined },
    change: (date?: string) => FacetPatch,
  ) =>
    h.label
      .key(label)
      .class("min-w-0 text-xs text-ink-muted")
      .children(
        label,
        h.input
          .attrs({ type: "date", min: limits.min, max: limits.max ?? "9999-12-31" })
          .class(dateInput + " text-ink")
          .value(period === undefined ? (value ?? "") : "")
          .on("change", (event) =>
            onChange({ ...change(event.value || undefined), period: undefined }),
          ),
      );

  return FilterMenu(h, {
    active: filterCount(search),
    triggerRef,
    open,
    onOpenChange,
    onClear: onChange(noFacets),
    content: [
      counts.projects.length > 0 &&
        h.fieldset.key("projects").children(
          h.legend.class(menuLegend).children("Projects"),
          counts.projects.length > searchableProjects &&
            h.div.class("px-3 pb-1").children(
              h.input
                .attrs({
                  type: "search",
                  "aria-label": "Find a project",
                  placeholder: "Find a project",
                  autocomplete: "off",
                })
                .class(dateInput)
                .value(find)
                .on("input", ({ value }) => onFind(value)),
            ),
          h.div.class("max-h-54 overflow-y-auto overscroll-contain").children(
            checks(projects, search.projects, (next) => ({ projects: next })),
            projects.length === 0 &&
              h.p.class("px-3 py-2 text-sm text-ink-muted").children("No projects match."),
          ),
        ),
      counts.machines.length > 0 &&
        h.fieldset
          .key("machines")
          .class(menuDivider)
          .children(
            h.legend.class("float-start w-full " + menuLegend).children("Machines"),
            checks(counts.machines, search.machines, (next) => ({ machines: next })),
          ),
      h.fieldset
        .key("agents")
        .class(menuDivider)
        .children(
          h.legend.class("float-start w-full " + menuLegend).children("Agents"),
          checks(counts.agents, search.agents, (next) => ({ agents: next })),
        ),
      h.fieldset
        .key("started")
        .class(menuDivider)
        .children(
          h.legend.class("float-start w-full " + menuLegend).children("Started"),
          h.div.class(menuRow + " w-full text-sm").children(
            h.label.attr("for", "sessions-period").children("Period"),
            Select(h, {
              tone: "soft",
              className: "w-40",
              element: h.select
                .attr("id", "sessions-period")
                .value(period ?? "")
                .on("change", ({ value }) =>
                  onChange({
                    period: SessionPeriod.literals.find((name) => name === value),
                    from: undefined,
                    to: undefined,
                  }),
                ),
              children: [
                h.option.attr("value", "").children("Any time"),
                ...SessionPeriod.literals.map((name) =>
                  h.option.key(name).attr("value", name).children(periodNames[name]),
                ),
              ],
            }),
          ),
          h.div.class("grid gap-2 px-3 pb-3 sm:grid-cols-2").children(
            date("From", search.from, { max: search.to }, (from) => ({ from })),
            date("To", search.to, { min: search.from }, (to) => ({ to })),
          ),
        ),
    ],
  });
}

export function activeFacets(search: SessionSearch, places: SessionPlaces) {
  const { projects = [], machines = [], agents = [], period, from, to } = search;

  const facet = (id: string, label: string, patch: FacetPatch) => ({ id, label, patch });

  return [
    ...projects.map((id) =>
      facet(id ?? "none", projectOf(places, id).name, {
        projects: listOrNothing(toggled(projects, id, false)),
      }),
    ),
    ...machines.map((id) =>
      facet(id, machineName(places, id), {
        machines: listOrNothing(toggled(machines, id, false)),
      }),
    ),
    ...agents.map((tool) =>
      facet(tool, agentNames[tool], { agents: listOrNothing(toggled(agents, tool, false)) }),
    ),
    ...(period === undefined
      ? [
          ...(from === undefined
            ? []
            : [facet("from", `From ${formatDate(from)}`, { from: undefined })]),
          ...(to === undefined ? [] : [facet("to", `To ${formatDate(to)}`, { to: undefined })]),
        ]
      : [facet("period", periodNames[period], { period: undefined })]),
  ];
}
