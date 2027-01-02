import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { OutcomeKind } from "@fleetfrog/protocol/domain/action";
import { activityRetentionDays } from "@fleetfrog/protocol/domain/activity";
import { Fleet, machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { ActivityKind } from "@fleetfrog/protocol/domain/hubEvent";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import { UserId } from "@fleetfrog/protocol/domain/user";

import { outcomeKinds, outcomeLabels } from "../../actions/actionCopy.ts";
import { facetOptions } from "../../overview/facetFields.ts";
import { FilterBar } from "../../overview/filters/FilterBar.ts";
import { choiceFilter } from "../../overview/filters/pageFilters.ts";
import { LiveUsers } from "../access/liveAccess.ts";
import { noFilters } from "./auditLogFilter.ts";

const FilterPatch = Schema.Struct({
  kinds: Schema.optional(Schema.Array(ActivityKind)),
  people: Schema.optional(Schema.Array(UserId)),
  machines: Schema.optional(Schema.Array(MachineId)),
  repositories: Schema.optional(Schema.Array(RepositoryKey)),
  outcomes: Schema.optional(Schema.Array(OutcomeKind)),
  before: Schema.optional(Schema.Undefined),
});
type FilterPatch = typeof FilterPatch.Type;

const Message = UiSchema.TaggedEnum({
  Filtered: { patch: FilterPatch },
});

const kindLabels = {
  Git: "Git actions",
  Machines: "Machines",
  Projects: "Projects",
  Library: "Library",
  Clients: "Clients",
  Sessions: "Sessions",
  Skills: "Skills",
  Accounts: "Accounts and sign-in",
  Settings: "Settings",
} satisfies Record<ActivityKind, string>;

export const AuditLogFilters = Html.component({
  name: "AuditLogFilters",
  props: Schema.Struct({
    route: AppRoute.subset(["AuditLog"]),
    fleet: Schema.NullOr(Fleet),
    admin: Schema.Boolean,
  }),
  model: Schema.Null,
  message: Message,
  queries: {
    users: { query: LiveUsers, args: ({ props }) => (props.admin ? {} : undefined) },
  },
})
  .make({
    init: () => null,
    update: {
      Filtered: ($, { patch }) =>
        $.run(Router.patchSearch(AppRoute, $.props.route, patch).pipe(Command.asNoop)),
    },
    view: (h) => {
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

      const peopleNames = new Map(accounts.map(({ id, displayName }) => [id, displayName]));

      const machineNames = new Map(
        fleet?.machines.map((machine) => [machine.id, machineLabel(machine)]),
      );

      const repositoryNames = new Map(
        fleet && [...fleet.archive, ...fleet.repositories].map(({ key, name }) => [key, name]),
      );

      const filter = (patch: FilterPatch) => Message.Filtered({ patch });

      return FilterBar(h, {
        key: "filters",
        shown: true,
        status: {
          text: `Last ${activityRetentionDays} days, newest first`,
          hint: null,
          note: null,
          searching: false,
        },
        search: null,
        actions: null,
        onClear: filter(noFilters),
        filters: [
          choiceFilter({
            id: "kind",
            options: ActivityKind.literals
              .filter((kind) => admin || kind !== "Accounts")
              .map((value) => ({ value, label: kindLabels[value], count: null })),
            active: kinds,
            label: (kind) => kindLabels[kind],
            onChange: (next) => filter({ kinds: next }),
          }),
          choiceFilter({
            id: "outcome",
            options: outcomeKinds.map((value) => ({
              value,
              label: outcomeLabels[value],
              count: null,
            })),
            active: outcomes,
            label: (outcome) => outcomeLabels[outcome],
            onChange: (next) => filter({ outcomes: next }),
          }),
          choiceFilter({
            id: "person",
            options: facetOptions(null, peopleNames.keys(), (id) => peopleNames.get(id) ?? id),
            active: people,
            label: (id) => peopleNames.get(id) ?? "Unknown person",
            problem: listed?._tag === "Failed" ? listed.message : null,
            onChange: (next) => filter({ people: next }),
          }),
          choiceFilter({
            id: "repository",
            options: facetOptions(
              null,
              repositoryNames.keys(),
              (key) => repositoryNames.get(key) ?? key,
            ),
            active: repositories,
            label: (key) => repositoryNames.get(key) ?? "Unknown repository",
            onChange: (next) => filter({ repositories: next }),
          }),
          choiceFilter({
            id: "machine",
            picture: (id) => fleet?.machines.find((machine) => machine.id === id),
            options: facetOptions(null, machineNames.keys(), (id) => machineNames.get(id) ?? id),
            active: machines,
            label: (id) => machineNames.get(id) ?? "Unknown machine",
            onChange: (next) => filter({ machines: next }),
          }),
        ],
      });
    },
  })
  .pipe(Component.provide(LiveUsers.layer));
