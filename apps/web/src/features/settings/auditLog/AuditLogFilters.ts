import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema, type View } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { MachineGlyph } from "#/ui/machineIcons/MachineIcon.ts";
import { OutcomeKind } from "@fleetfrog/protocol/domain/action";
import { Fleet, machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { ActivityKind } from "@fleetfrog/protocol/domain/hubEvent";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import { UserId } from "@fleetfrog/protocol/domain/user";

import { outcomeKinds, outcomeLabels } from "../../actions/actionCopy.ts";
import { LiveUsers } from "../access/liveAccess.ts";
import { isFiltered, noFilters } from "./auditLogFilter.ts";
import { StatusDot } from "./RunCountChips.ts";

const Message = UiSchema.TaggedEnum({
  ChangedKinds: { values: Schema.Array(ActivityKind) },
  ChangedPeople: { values: Schema.Array(UserId) },
  ChangedMachines: { values: Schema.Array(MachineId) },
  ChangedRepositories: { values: Schema.Array(RepositoryKey) },
  ChangedOutcomes: { values: Schema.Array(OutcomeKind) },
  ChangedQuery: { query: Schema.String },
  ToggledFilters: {},
  ClearedAll: {},
});

type Msg = typeof Message.Type;

function choiceGroup<Value extends string>(
  h: Html.H<Msg>,
  options: {
    legend: string;
    choices: ReadonlyArray<{
      value: Value;
      label: string;
      icon?: View.Content<Msg>;
      marker?: View.Content<Msg>;
    }>;
    selected: readonly Value[];
    onChange: (values: readonly Value[]) => Msg;
    empty: string;
    search?: View.Content<Msg>;
  },
) {
  const { legend, choices, selected, onChange, empty, search } = options;

  return h.fieldset.class("min-w-0").children(
    h.legend
      .class(
        "mb-1 flex w-full items-baseline justify-between gap-2 px-2.5 text-xs font-medium text-ink-muted",
      )
      .children(
        legend,
        selected.length > 0 && h.span.class("font-normal").children(`${selected.length} selected`),
      ),
    search,
    h.ul.class("space-y-px md:max-h-80 md:overflow-y-auto").children(
      choices.length === 0 && h.li.class("px-2.5 py-1.5 text-sm text-ink-muted").children(empty),
      choices.map(({ value, label, icon, marker }) =>
        h.li.key(value).children(
          h.label
            .class(
              "flex min-h-8 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-sm text-ink-muted hover:bg-surface-raised hover:text-ink has-checked:text-ink",
            )
            .children(
              h.input
                .attr("type", "checkbox")
                .class("size-4 shrink-0 accent-accent")
                .checked(selected.includes(value))
                .on("change", ({ checked }) =>
                  onChange(
                    checked ? [...selected, value] : selected.filter((item) => item !== value),
                  ),
                ),
              icon,
              h.span
                .attr("title", label)
                .class("min-w-0 flex-1 wrap-anywhere md:truncate")
                .children(label),
              marker,
            ),
        ),
      ),
    ),
  );
}

const kindLabels = {
  Git: "Git actions",
  Machines: "Machines",
  Projects: "Projects",
  Library: "Library",
  Clients: "Clients",
  Sessions: "Sessions",
  Accounts: "Accounts and sign-in",
  Settings: "Settings",
} satisfies Record<ActivityKind, string>;

const toggleClass =
  "rounded-md px-2 py-1 text-sm pointer-coarse:min-h-9 text-ink-muted hover:bg-surface-raised hover:text-ink";

export const AuditLogFilters = Html.component({
  name: "AuditLogFilters",
  props: Schema.Struct({
    route: AppRoute.subset(["AuditLog"]),
    fleet: Schema.NullOr(Fleet),
    admin: Schema.Boolean,
  }),
  model: Schema.Struct({ query: Schema.String, shown: Schema.Boolean }),
  message: Message,
  queries: {
    users: { query: LiveUsers, args: ({ props }) => (props.admin ? {} : undefined) },
  },
})
  .make({
    init: () => ({ query: "", shown: false }),
    update: {
      ChangedKinds: ($, { values }) =>
        $.run(
          Router.patchSearch(AppRoute, $.props.route, {
            kinds: values.length ? values : undefined,
          }).pipe(Command.asNoop),
        ),
      ChangedPeople: ($, { values }) =>
        $.run(
          Router.patchSearch(AppRoute, $.props.route, {
            people: values.length ? values : undefined,
          }).pipe(Command.asNoop),
        ),
      ChangedMachines: ($, { values }) =>
        $.run(
          Router.patchSearch(AppRoute, $.props.route, {
            machines: values.length ? values : undefined,
          }).pipe(Command.asNoop),
        ),
      ChangedRepositories: ($, { values }) =>
        $.run(
          Router.patchSearch(AppRoute, $.props.route, {
            repositories: values.length ? values : undefined,
          }).pipe(Command.asNoop),
        ),
      ChangedOutcomes: ($, { values }) =>
        $.run(
          Router.patchSearch(AppRoute, $.props.route, {
            outcomes: values.length ? values : undefined,
          }).pipe(Command.asNoop),
        ),
      ChangedQuery: ($, { query }) => $.evolve({ query }),
      ToggledFilters: ($) => $.evolve({ shown: !$.model.shown }),
      ClearedAll: ($) =>
        $.evolve({ query: "" }).run(
          Router.patchSearch(AppRoute, $.props.route, noFilters).pipe(Command.asNoop),
        ),
    },
    view: (h, { query, shown }) => {
      const { route, fleet, admin } = h.props;

      const {
        kinds = [],
        people = [],
        machines = [],
        repositories = [],
        outcomes = [],
      } = route.search;

      const { users } = h.queries;
      const listed = AsyncResult.isSuccess(users) ? users.value : null;
      const accounts = listed?._tag === "Ready" ? listed.value : [];
      const needle = query.trim().toLocaleLowerCase();

      const all = fleet ? [...fleet.archive, ...fleet.repositories] : [];
      const names = new Map(all.map(({ key, name }) => [key, name]));

      const choices = Array.from(names, ([value, label]) => ({ value, label }))
        .filter(
          ({ value, label }) =>
            repositories.includes(value) || label.toLocaleLowerCase().includes(needle),
        )
        .toSorted((a, b) => a.label.localeCompare(b.label));

      const inUse = Object.entries({
        Kind: kinds,
        Person: people,
        Outcome: outcomes,
        Machine: machines,
        Repository: repositories,
      }).flatMap(([name, chosen]) => (chosen.length > 0 ? [name] : []));

      return h.section
        .attr("aria-labelledby", "audit-log-filters")
        .class("border-t border-line px-3 py-2 md:py-4")
        .children(
          h.div
            .class(
              "flex min-h-8 items-center gap-2 bg-surface ps-1 max-md:sticky max-md:top-(--app-header-height) max-md:z-[1] max-md:py-1 sm:ps-5 md:mb-3 md:ps-2.5",
            )
            .children(
              h.h2
                .class("me-auto min-w-0 text-sm font-medium")
                .children(
                  h.span.attr("id", "audit-log-filters").children("Filters"),
                  !shown &&
                    inUse.length > 0 &&
                    h.span
                      .class("font-normal text-ink-muted md:hidden")
                      .children(`: ${inUse.join(", ")}`),
                ),
              isFiltered(route.search) &&
                h.button
                  .attr("type", "button")
                  .class(toggleClass)
                  .on("click", Message.ClearedAll())
                  .children("Clear all"),
              h.button
                .attrs({
                  type: "button",
                  "aria-expanded": shown ? "true" : "false",
                  "aria-controls": "audit-log-filter-lists",
                })
                .class(toggleClass + " md:hidden")
                .on("click", Message.ToggledFilters())
                .children(shown ? "Hide" : "Show"),
            ),
          h.div
            .attr("id", "audit-log-filter-lists")
            .class(
              `mt-2 grid-cols-2 gap-x-2 gap-y-5 max-md:max-h-[clamp(8rem,100dvh-26rem,18rem)] max-md:overflow-y-auto md:mt-0 md:block md:space-y-5 ${shown ? "grid" : "hidden"}`,
            )
            .children(
              (!admin || listed !== null) && [
                choiceGroup(h, {
                  legend: "Kind",
                  choices: ActivityKind.literals
                    .filter((value) => admin || value !== "Accounts")
                    .map((value) => ({ value, label: kindLabels[value] })),
                  selected: kinds,
                  onChange: (values) => Message.ChangedKinds({ values }),
                  empty: "No kinds",
                }),
                admin &&
                  choiceGroup(h, {
                    legend: "Person",
                    choices: accounts.map(({ id, displayName }) => ({
                      value: id,
                      label: displayName,
                    })),
                    selected: people,
                    onChange: (values) => Message.ChangedPeople({ values }),
                    empty: listed?._tag === "Failed" ? listed.message : "No accounts yet",
                  }),
                choiceGroup(h, {
                  legend: "Outcome",
                  choices: outcomeKinds.map((value) => ({
                    value,
                    label: outcomeLabels[value],
                    marker: StatusDot(h, value),
                  })),
                  selected: outcomes,
                  onChange: (values) => Message.ChangedOutcomes({ values }),
                  empty: "No outcomes",
                }),
                choiceGroup(h, {
                  legend: "Machine",
                  choices: (fleet?.machines ?? []).map((machine) => ({
                    value: machine.id,
                    label: machineLabel(machine),
                    icon: MachineGlyph(h, {
                      key: machine.id,
                      machine,
                      className: "text-ink-muted",
                    }),
                  })),
                  selected: machines,
                  onChange: (values) => Message.ChangedMachines({ values }),
                  empty: "No machines are paired",
                }),
                choiceGroup(h, {
                  legend: "Repository",
                  choices,
                  selected: repositories,
                  onChange: (values) => Message.ChangedRepositories({ values }),
                  empty: needle === "" ? "No repositories yet" : "No repositories match",
                  search: h.input
                    .attrs({
                      type: "search",
                      placeholder: "Find a repository",
                      "aria-label": "Find a repository",
                      autocomplete: "off",
                      spellcheck: "false",
                    })
                    .value(query)
                    .on("input", ({ value }) => Message.ChangedQuery({ query: value }))
                    .class(
                      "mb-1 min-h-8 w-full rounded-md border border-line bg-canvas px-2.5 text-sm",
                    ),
                }),
              ],
            ),
        );
    },
  })
  .pipe(Component.provide(LiveUsers.layer));
