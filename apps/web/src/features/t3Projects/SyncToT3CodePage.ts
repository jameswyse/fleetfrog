import { Array as Arr, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { ArrowLeft } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { currentFleet, fleetQuery } from "#/rpc/fleetQuery.ts";
import { backToList } from "#/ui/backToList.ts";
import { Button } from "#/ui/Button.ts";
import { clearsAppHeader } from "#/ui/clearsAppHeader.ts";
import { Icon } from "#/ui/Icon.ts";
import { PanelLoading } from "#/ui/Loading.ts";
import { plural } from "#/ui/plural.ts";
import {
  ChosenT3Changes,
  PlannedT3Change,
  T3MachineResult,
  T3ProjectsPlan,
} from "@fleetfrog/protocol/dashboard/t3ProjectUpdate";

import { chosenChanges, flip } from "./chosenT3Changes.ts";
import { machineProblemList } from "./machineProblemList.ts";
import { planRows } from "./planRows.ts";
import { syncResults } from "./syncResults.ts";
import { syncToT3Code } from "./t3ProjectCopy.ts";
import { readPlanAgain, ReadT3Plan, syncProgress, SyncToT3Code } from "./t3ProjectQueries.ts";

import type { View } from "effect/ui";

import type { Machine } from "@fleetfrog/protocol/domain/fleet";

const Message = UiSchema.TaggedEnum({
  ...syncProgress,
  FleetChanged: {},
  Opened: { projectId: Schema.String },
  Ticked: { changes: Schema.Array(PlannedT3Change), ticked: Schema.Boolean },
  Submitted: {},
  CheckedAgain: {},
});
type Message = typeof Message.Type;

const Sent = Schema.Struct({
  plan: T3ProjectsPlan,
  changes: Schema.NonEmptyArray(ChosenT3Changes),
  results: Schema.Array(T3MachineResult),
  finished: Schema.Boolean,
});

const checkingT3Code = "Checking T3 Code…";
const headingRef = Html.ref("SyncToT3Code", "h1");
const focusHeading = HtmlCommand.focus(headingRef, () => Component.noop);

const readyMachines = (machines: readonly Machine[]) =>
  machines.flatMap(({ id, connection, allowsT3Projects }) =>
    connection._tag === "Online" && allowsT3Projects ? id : [],
  );

function describeNoChanges({ machines }: T3ProjectsPlan, checking: boolean) {
  if (checking) {
    return checkingT3Code;
  }

  const unread = machines.filter(({ problem }) => problem !== null).length;

  if (machines.length === 0) {
    return "T3 Code isn't on a machine that has your projects.";
  }

  if (unread === machines.length) {
    const failed = machines.some(
      ({ problem }) => problem !== "NotAllowed" && problem !== "Offline" && problem !== "OldAgent",
    );

    if (failed) {
      return "No machine is ready to sync.";
    }

    return machines.some(({ problem }) => problem === "NotAllowed")
      ? "Turn on syncing for a machine to get started."
      : null;
  }

  return unread > 0
    ? "T3 Code matches FleetFrog on every machine FleetFrog could check."
    : "T3 Code matches FleetFrog.";
}

function describeSelection(chosen: readonly ChosenT3Changes[], checking: boolean) {
  if (checking) {
    return checkingT3Code;
  }

  const count = chosen.reduce((sum, { keys }) => sum + keys.length, 0);

  return count > 0
    ? `${plural(count, "change")} on ${plural(chosen.length, "machine")}`
    : "Nothing selected";
}

export const SyncToT3CodePage = Html.component({
  name: "SyncToT3CodePage",
  props: Schema.Struct({}),
  model: Schema.Struct({
    ready: Schema.NullOr(Schema.Array(Schema.String)),
    open: Schema.Array(Schema.String),
    flipped: Schema.Array(Schema.String),
    sent: Schema.NullOr(Sent),
    keepsList: Schema.Boolean,
  }),
  restore: false,
  message: Message,
  queries: {
    fleet: { ...fleetQuery, onChange: () => Message.FleetChanged() },
    plan: { query: ReadT3Plan, args: () => ({}) },
  },
})
  .make({
    init: ($) =>
      $.set({ ready: null, open: [], flipped: [], sent: null, keepsList: false }).run(focusHeading),
    update: {
      FleetChanged: ($) => {
        const fleet = currentFleet($.queries.fleet);

        if (!fleet) {
          return $.model;
        }

        const { ready: before, sent, keepsList } = $.model;
        const ready = readyMachines(fleet.machines);
        const next = $.evolve({ ready });

        return before && !sent && ready.some((id) => !before.includes(id))
          ? $.evolve({ ready, keepsList: keepsList || !$.queries.plan.waiting }).run(
              readPlanAgain.make({}),
            )
          : next;
      },
      Opened: ($, { projectId }) => {
        const { open } = $.model;

        return $.evolve({
          open: open.includes(projectId)
            ? open.filter((id) => id !== projectId)
            : [...open, projectId],
        });
      },
      Ticked: ($, { changes, ticked }) =>
        $.evolve({ flipped: flip($.model.flipped, { changes, ticked }) }),
      Submitted: ($) => {
        const { plan } = $.queries;

        if (!AsyncResult.isSuccess(plan) || plan.waiting || $.model.sent) {
          return $.model;
        }

        const changes = chosenChanges(plan.value, new Set($.model.flipped));

        return Arr.isArrayNonEmpty(changes)
          ? $.evolve({ sent: { plan: plan.value, changes, results: [], finished: false } }).run(
              SyncToT3Code.make({ changes }),
              focusHeading,
            )
          : $.model;
      },
      Reported: ($, { result }) =>
        $.model.sent
          ? $.evolve({ sent: { ...$.model.sent, results: [...$.model.sent.results, result] } })
          : $.model,
      Finished: ($) =>
        $.model.sent ? $.evolve({ sent: { ...$.model.sent, finished: true } }) : $.model,
      CheckedAgain: ($) =>
        $.evolve({
          sent: null,
          flipped: $.model.sent ? [] : $.model.flipped,
          keepsList: false,
        }).run(readPlanAgain.make({}), focusHeading),
    },
    view: (h, { open, flipped, sent, keepsList }) => {
      const { plan } = h.queries;
      const machines = currentFleet(h.queries.fleet)?.machines ?? [];

      const page = <R = never>(
        content: View.Children<Message, R>,
        actions: View.Children<Message, never>[number] = null,
      ) =>
        h.div.class("flex w-full flex-1 flex-col pb-28 text-sm md:pb-16", clearsAppHeader).children(
          h.header
            .class(
              "md:sticky md:top-(--app-header-height) md:z-[1] md:border-b md:border-line md:bg-canvas",
            )
            .children(
              h.div
                .class(
                  "mx-auto flex w-full max-w-repositories flex-col px-4 pt-2 sm:px-8 md:min-h-15 md:flex-row md:items-center md:gap-2 md:py-2",
                )
                .children(
                  h.a
                    .attrs({ href: AppRoute.Projects.href(), title: "Projects" })
                    .class(
                      "inline-flex min-h-11 items-center gap-1.5 text-accent-text md:-ms-2 md:size-9 md:min-h-0 md:shrink-0 md:justify-center md:rounded-md md:text-ink-muted md:hover:bg-surface-raised md:hover:text-ink",
                    )
                    .onMount(backToList())
                    .children(
                      Icon(h, ArrowLeft, "size-4 md:size-4.5 rtl:-scale-x-100"),
                      h.span.class("md:sr-only").children("Projects"),
                    ),
                  h.h1
                    .ref(headingRef)
                    .attr("tabindex", "-1")
                    .class("text-xl font-semibold outline-none md:me-auto md:text-lg")
                    .children(syncToT3Code),
                  actions,
                ),
            ),
          h.div
            .class("mx-auto flex w-full max-w-repositories flex-1 flex-col gap-4 px-4 pt-4 sm:px-8")
            .children(...content),
        );

      const checkAgain = (label = "Check again") =>
        Button(h, { className: "max-md:min-h-11", onPress: Message.CheckedAgain() }).children(
          label,
        );

      if (sent) {
        return page([
          syncResults(h, sent, machines),
          sent.finished && h.div.children(checkAgain()),
        ]);
      }

      if (AsyncResult.isInitial(plan) || (plan.waiting && !keepsList)) {
        return page([PanelLoading(h, "Checking T3 Code on your machines…")]);
      }

      if (AsyncResult.isFailure(plan)) {
        return page([
          h.div
            .class("space-y-3")
            .children(
              h.p.attr("role", "alert").children("The hub couldn't check T3 Code."),
              checkAgain("Try again"),
            ),
        ]);
      }

      const { projects } = plan.value;
      const flips = new Set(flipped);
      const chosen = chosenChanges(plan.value, flips);

      const noChanges = projects.length === 0 ? describeNoChanges(plan.value, plan.waiting) : null;

      const archives = projects.some((project) =>
        project.machines.some(({ changes }) =>
          changes.some((change) => change._tag === "Archive" && !change.unfinished),
        ),
      );

      const actions =
        projects.length > 0
          ? h.div
              .class(
                "flex items-center gap-3 max-md:fixed max-md:inset-x-4 max-md:bottom-2 max-md:z-[2] max-md:rounded-xl max-md:border max-md:border-line max-md:bg-surface-raised max-md:p-3 max-md:shadow-lg sm:max-md:inset-x-8",
              )
              .children(
                h.p
                  .attr("role", "status")
                  .class("me-auto min-w-0 font-medium tabular-nums")
                  .children(describeSelection(chosen, plan.waiting)),
                Button(h, {
                  tone: "primary",
                  className: "shrink-0 max-md:min-h-11",
                  disabled: chosen.length === 0 || plan.waiting,
                  onPress: Message.Submitted(),
                }).children(syncToT3Code),
              )
          : null;

      return page(
        [
          noChanges && h.p.attr("role", "status").children(noChanges),
          archives &&
            h.p
              .class("max-w-[90ch] text-ink-muted")
              .children(
                "Archiving hides a project from T3 Code's project pickers. Its threads stay in the sidebar under its old name, and you can still reply. To undo it, choose Unarchive in T3 Code's Settings › Projects.",
              ),
          projects.length > 0 &&
            planRows(h, plan.value, {
              machines,
              flipped: flips,
              open: new Set(open),
              onOpen: (projectId) => Message.Opened({ projectId }),
              onTick: (changes, ticked) => Message.Ticked({ changes, ticked }),
            }),
          machineProblemList(h, plan.value, {
            known: machines,
            checking: plan.waiting,
            onCheckAgain: Message.CheckedAgain(),
          }),
        ],
        actions,
      );
    },
  })
  .pipe(Component.provide([ReadT3Plan.layer, SyncToT3Code.layer]));
