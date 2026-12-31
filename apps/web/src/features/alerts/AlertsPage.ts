import { Schema, Struct } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";

import { AppRoute } from "#/app/routes.ts";
import { currentFleet, fleetQuery } from "#/rpc/fleetQuery.ts";
import { Button, Spinner } from "#/ui/Button.ts";
import { notice } from "#/ui/notice.ts";
import { finishSaving, SaveState } from "#/ui/SaveState.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";
import {
  AlertCondition,
  alertConditions,
  AlertDismissal,
  AlertId,
  AlertSwitch,
  pastAlertsLimit,
  pastAlertsPageSize,
} from "@fleetfrog/protocol/domain/alert";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { facetOptions } from "../overview/facetFields.ts";
import { FilterBar } from "../overview/filters/FilterBar.ts";
import { choiceFilter } from "../overview/filters/pageFilters.ts";
import { activeAlertRow, alertSection, pastAlertRow } from "./alertRows.ts";
import { LiveAlertsTurnedOff, SwitchAlert, turnedOffQuery } from "./alertsTurnedOff.ts";
import { DismissAlert } from "./dismissAlert.ts";
import { FocusEndedAlert } from "./focusEndedAlert.ts";
import { FocusOlderAlert, showOlderId } from "./focusOlderAlert.ts";
import { alertsQuery } from "./liveAlerts.ts";
import { LivePastAlerts } from "./pastAlerts.ts";

import type { ActiveAlert, PastAlert } from "@fleetfrog/protocol/domain/alert";

const FilterPatch = Schema.Struct({
  conditions: Schema.optional(Schema.Array(AlertCondition)),
  machines: Schema.optional(Schema.Array(MachineId)),
});

const Message = UiSchema.TaggedEnum({
  Filtered: { patch: FilterPatch },
  ChangedMenu: { id: Schema.NullOr(AlertId) },
  Dismissed: AlertDismissal.fields,
  FinishedChanging: { state: SaveState },
  Switched: { id: AlertId, change: AlertSwitch },
  Revealed: { id: AlertId },
  RequestedOlder: { after: AlertId, shown: Schema.Int },
  ReceivedPast: {},
});

const changing = notice("change-alert");

export const AlertsView = Html.component({
  name: "AlertsView",
  props: Schema.Struct({ route: AppRoute.subset(["Alerts"]) }),
  model: Schema.Struct({
    menu: Schema.NullOr(AlertId),
    revealed: Schema.NullOr(AlertId),
    limit: Schema.Int,
    olderThan: Schema.NullOr(AlertId),
    turningOff: Schema.NullOr(AlertId),
  }),
  message: Message,
  reads: { toasts: { provider: ToastProvider, optional: true } },
  queries: {
    fleet: fleetQuery,
    active: alertsQuery,
    turnedOff: turnedOffQuery,
    past: {
      query: LivePastAlerts,
      args: ({ props, model }) => {
        const { conditions = [], machines = [], alert = null } = props.route.search;

        return { conditions, machines, including: alert, limit: model.limit };
      },
      onChange: (past) =>
        AsyncResult.isSuccess(past) && !past.waiting ? Message.ReceivedPast() : undefined,
    },
  },
}).make({
  init: () => ({
    menu: null,
    revealed: null,
    limit: pastAlertsPageSize,
    olderThan: null,
    turningOff: null,
  }),
  update: {
    Filtered: ($, { patch }) =>
      $.evolve({ limit: pastAlertsPageSize, olderThan: null }).run(
        Router.patchSearch(AppRoute, $.props.route, { ...patch, alert: undefined }).pipe(
          Command.asNoop,
        ),
      ),
    ChangedMenu: ($, { id }) => $.evolve({ menu: id }),
    Dismissed: ($, { id, dismissed }) =>
      $.evolve({ menu: null })
        .send(ToastProvider, changing.cleared)
        .run(
          DismissAlert.make({ id, dismissed }).pipe(
            Command.map((state) => Message.FinishedChanging({ state })),
          ),
        ),
    FinishedChanging: ($, { state }) =>
      state._tag === "Failed"
        ? $.evolve({}).send(ToastProvider, changing.failed(state.message))
        : $.model,
    Switched: ($, { id, change }) =>
      $.evolve({ menu: null, turningOff: change.on ? null : id })
        .send(ToastProvider, changing.cleared)
        .run(SwitchAlert.make(change).pipe(finishSaving(Message.FinishedChanging))),
    Revealed: ($, { id }) => $.evolve({ revealed: id }),
    RequestedOlder: ($, { after, shown }) =>
      $.evolve({
        limit: (limit) => Math.min(Math.max(limit, shown) + pastAlertsPageSize, pastAlertsLimit),
        olderThan: after,
      }),
    ReceivedPast: ($) => {
      const { olderThan, turningOff } = $.model;

      if (olderThan !== null) {
        return $.evolve({ olderThan: null }).run(
          FocusOlderAlert.make({ after: olderThan }).pipe(Command.asNoop),
        );
      }

      return turningOff === null
        ? $.model
        : $.evolve({ turningOff: null }).run(
            FocusEndedAlert.make({ id: turningOff }).pipe(Command.asNoop),
          );
    },
  },
  view: (h, { menu, revealed, limit, olderThan }) => {
    const { conditions = [], machines = [], alert: marked } = h.props.route.search;
    const fleet = currentFleet(h.queries.fleet);

    const loaded = AsyncResult.isSuccess(h.queries.active) ? h.queries.active.value : null;
    const history = AsyncResult.isSuccess(h.queries.past) ? h.queries.past.value : null;
    const off = AsyncResult.isSuccess(h.queries.turnedOff) ? h.queries.turnedOff.value : null;
    const turnedOff = off?._tag === "Ready" ? off.value : [];
    const loadingOlder = olderThan !== null;

    const filtered = conditions.length > 0 || machines.length > 0;

    const machineNames = new Map(
      fleet?.machines.map((machine) => [machine.id, machineLabel(machine)]),
    );

    const matches = ({ condition, machineId }: ActiveAlert | PastAlert) =>
      (conditions.length === 0 || conditions.some((chosen) => chosen === condition)) &&
      (machines.length === 0 || (machineId !== null && machines.includes(machineId)));

    const active = (loaded ?? []).filter(matches);
    const past = history?._tag === "Ready" ? history.value.alerts.filter(matches) : [];
    const oldest = past.at(-1);
    const nothingListed = active.length === 0 && past.length === 0;

    const marking = (id: AlertId) => ({
      marked: id === marked,
      onReveal: id === marked && id !== revealed ? Message.Revealed({ id }) : null,
    });

    const rowMenu = (id: AlertId) => ({
      menuOpen: id === menu,
      turnedOff,
      onMenu: (open: boolean) => Message.ChangedMenu({ id: open ? id : null }),
      onSwitch: (change: AlertSwitch) => Message.Switched({ id, change }),
    });

    const filters = FilterBar(h, {
      key: "filters",
      shown: true,
      status: { text: null, hint: null, note: null, searching: false },
      search: null,
      actions: null,
      onClear: Message.Filtered({ patch: { conditions: undefined, machines: undefined } }),
      filters: [
        choiceFilter({
          id: "condition",
          options: Struct.keys(alertConditions).map((value) => ({
            value,
            label: alertConditions[value].label,
            count: null,
          })),
          active: conditions,
          label: (condition) => alertConditions[condition].label,
          onChange: (next) => Message.Filtered({ patch: { conditions: next, machines } }),
        }),
        choiceFilter({
          id: "machine",
          picture: (id) => fleet?.machines.find((machine) => machine.id === id),
          options: facetOptions(null, machineNames.keys(), (id) => machineNames.get(id) ?? id),
          active: machines,
          label: (id) => machineNames.get(id) ?? "Unknown machine",
          onChange: (next) => Message.Filtered({ patch: { conditions, machines: next } }),
        }),
      ],
    });

    const nothingShown = h.p
      .class("py-16 text-center text-sm text-ink-muted")
      .children(filtered ? "No alerts match." : "Nothing needs attention.");

    const sections = h.div
      .class("overflow-hidden rounded-lg border border-line bg-surface")
      .children(
        (active.length > 0 || !filtered) &&
          alertSection(h, "Active", active.length > 0 ? ["Started"] : [], [
            active.length > 0
              ? h.ul.class("border-t border-line").children(
                  active.map((alert) =>
                    activeAlertRow(h, alert, {
                      ...marking(alert.id),
                      ...rowMenu(alert.id),
                      onDismiss: (dismissed) => Message.Dismissed({ id: alert.id, dismissed }),
                    }),
                  ),
                )
              : h.p
                  .class("border-t border-line px-4 py-6 text-sm text-ink-muted")
                  .children("Nothing needs attention."),
          ]),
        past.length > 0 &&
          alertSection(
            h,
            "Past",
            ["Started", "Ended", "Lasted"],
            [
              h.ul
                .class("border-t border-line")
                .children(
                  past.map((alert) =>
                    pastAlertRow(h, alert, { ...marking(alert.id), ...rowMenu(alert.id) }),
                  ),
                ),
            ],
          ).class("border-t border-line first:border-t-0"),
      );

    return h.div.class("flex min-w-0 flex-col gap-3 px-4 pt-3 pb-4 sm:px-6").children(
      h.div
        .class("flex min-w-0 items-center gap-4")
        .children(
          h.h1
            .attrs({ tabindex: "-1", autofocus: "" })
            .class("text-lg font-semibold tracking-tight")
            .children("Alerts"),
          h.div.class("min-w-0 flex-1").children(filters),
        ),
      history?._tag === "Failed" &&
        h.p.attr("role", "alert").class("text-sm text-danger").children(history.message),
      loaded === null || history === null || (nothingListed && h.queries.past.waiting)
        ? waitingForHub(h, h.queries.fleet, "page", "Hub")
        : nothingListed
          ? nothingShown
          : sections,
      history?._tag === "Ready" &&
        history.value.hasMore &&
        oldest !== undefined &&
        limit < pastAlertsLimit &&
        h.div.class("flex justify-center").children(
          Button(h, {
            disabled: loadingOlder || h.queries.past.waiting,
            focusableWhenDisabled: true,
            onPress: Message.RequestedOlder({ after: oldest.id, shown: past.length }),
          })
            .attr("id", showOlderId)
            .children(loadingOlder && Spinner(h), "Show older"),
        ),
    );
  },
});

export const AlertsPage = AlertsView.pipe(
  Component.provide([
    LivePastAlerts.layer,
    DismissAlert.layer,
    FocusOlderAlert.layer,
    FocusEndedAlert.layer,
    LiveAlertsTurnedOff.layer,
    SwitchAlert.layer,
  ]),
);
