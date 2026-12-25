import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { OutcomeKind } from "@fleetfrog/protocol/domain/action";
import { activityRetentionDays } from "@fleetfrog/protocol/domain/activity";
import { Fleet, machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { ActivityKind } from "@fleetfrog/protocol/domain/hubEvent";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import { UserId } from "@fleetfrog/protocol/domain/user";

import { outcomeKinds, outcomeLabels } from "../../actions/actionCopy.ts";
import {
  checkFacet,
  facetOptions,
  listOrNothing,
  searchFacet,
} from "../../overview/facetFields.ts";
import { facetChips, type ActiveFacet } from "../../overview/overviewFeedback.ts";
import { FilterMenu, menuDivider, menuLegend, toggled } from "../../overview/overviewMenus.ts";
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
  ToggledMenu: { open: Schema.Boolean },
  Filtered: { patch: FilterPatch },
  RemovedFilter: { patch: FilterPatch },
  FoundRepository: { find: Schema.String },
});

const filterButton = Html.ref("Audit log filter", "button");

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

export const AuditLogFilters = Html.component({
  name: "AuditLogFilters",
  props: Schema.Struct({
    route: AppRoute.subset(["AuditLog"]),
    fleet: Schema.NullOr(Fleet),
    admin: Schema.Boolean,
  }),
  model: Schema.Struct({ open: Schema.Boolean, find: Schema.String }),
  message: Message,
  queries: {
    users: { query: LiveUsers, args: ({ props }) => (props.admin ? {} : undefined) },
  },
})
  .make({
    init: () => ({ open: false, find: "" }),
    update: {
      ToggledMenu: ($, { open }) => $.evolve({ open, find: "" }),
      Filtered: ($, { patch }) =>
        $.run(Router.patchSearch(AppRoute, $.props.route, patch).pipe(Command.asNoop)),
      RemovedFilter: ($, { patch }) =>
        $.run(Router.patchSearch(AppRoute, $.props.route, patch).pipe(Command.asNoop)).run(
          HtmlCommand.focus(filterButton, () => Component.noop),
        ),
      FoundRepository: ($, { find }) => $.evolve({ find }),
    },
    view: (h, { open, find }) => {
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

      const facets: ReadonlyArray<ActiveFacet<FilterPatch>> = [
        ...kinds.map((kind) => ({
          id: kind,
          label: kindLabels[kind],
          patch: { kinds: listOrNothing(toggled(kinds, kind, false)) },
        })),
        ...outcomes.map((outcome) => ({
          id: outcome,
          label: outcomeLabels[outcome],
          patch: { outcomes: listOrNothing(toggled(outcomes, outcome, false)) },
        })),
        ...people.map((id) => ({
          id,
          label: peopleNames.get(id) ?? "Unknown person",
          patch: { people: listOrNothing(toggled(people, id, false)) },
        })),
        ...machines.map((id) => ({
          id,
          label: machineNames.get(id) ?? "Unknown machine",
          patch: { machines: listOrNothing(toggled(machines, id, false)) },
        })),
        ...repositories.map((key) => ({
          id: key,
          label: repositoryNames.get(key) ?? "Unknown repository",
          patch: { repositories: listOrNothing(toggled(repositories, key, false)) },
        })),
      ];

      const menu = FilterMenu(h, {
        active: facets.length,
        triggerRef: filterButton,
        open,
        onOpenChange: (next) => Message.ToggledMenu({ open: next }),
        onClear: filter(noFilters),
        content: [
          checkFacet(h, {
            legend: "Kind",
            options: ActivityKind.literals
              .filter((kind) => admin || kind !== "Accounts")
              .map((value) => ({ value, label: kindLabels[value], count: null })),
            active: kinds,
            onChange: (next) => filter({ kinds: next }),
          }),
          checkFacet(h, {
            legend: "Outcome",
            options: outcomeKinds.map((value) => ({
              value,
              label: outcomeLabels[value],
              count: null,
            })),
            active: outcomes,
            onChange: (next) => filter({ outcomes: next }),
          }),
          checkFacet(h, {
            legend: "Person",
            options: facetOptions(null, peopleNames.keys(), (id) => peopleNames.get(id) ?? id),
            active: people,
            onChange: (next) => filter({ people: next }),
          }),
          listed?._tag === "Failed" &&
            h.div
              .key("people-unavailable")
              .class(menuDivider)
              .children(
                h.p.class(menuLegend).children("Person"),
                h.p.class("px-3 py-2 text-sm text-ink-muted").children(listed.message),
              ),
          searchFacet(h, {
            noun: "repository",
            legend: "Repository",
            options: facetOptions(
              null,
              repositoryNames.keys(),
              (key) => repositoryNames.get(key) ?? key,
            ),
            active: repositories,
            find,
            onFind: (next) => Message.FoundRepository({ find: next }),
            onChange: (next) => filter({ repositories: next }),
          }),
          checkFacet(h, {
            legend: "Machine",
            options: facetOptions(null, machineNames.keys(), (id) => machineNames.get(id) ?? id),
            active: machines,
            onChange: (next) => filter({ machines: next }),
          }),
        ],
      });

      return h.div.class("space-y-3").children(
        h.div
          .class("flex flex-wrap items-center justify-between gap-x-4 gap-y-2")
          .children(
            h.p
              .class("text-sm text-ink-muted")
              .children(`Last ${activityRetentionDays} days, newest first`),
            menu,
          ),
        facets.length > 0 &&
          facetChips(h, {
            facets,
            searching: false,
            status: null,
            onRemove: (patch) => Message.RemovedFilter({ patch }),
          }),
      );
    },
  })
  .pipe(Component.provide(LiveUsers.layer));
