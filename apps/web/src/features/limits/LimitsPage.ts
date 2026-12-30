import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { TooltipProvider } from "effect/ui/kit";
import { Gauge as GaugeIcon, RefreshCw } from "lucide";

import { currentFleet, fleetQuery } from "#/rpc/fleetQuery.ts";
import { isOutdated, loadedValue } from "#/rpc/keepLoaded.ts";
import { agentNames } from "#/ui/agentNames.ts";
import { Button, Spinner } from "#/ui/Button.ts";
import { clearsAppHeader } from "#/ui/clearsAppHeader.ts";
import { guideLink } from "#/ui/guideLink.ts";
import { Icon } from "#/ui/Icon.ts";
import { pageLoadingMark } from "#/ui/Loading.ts";
import { RefreshNotice } from "#/ui/RefreshNotice.ts";
import { Now } from "#/ui/RelativeTime.ts";
import { AccountLimits, paceWhenRead } from "@fleetfrog/protocol/domain/limits";

import { machineNameIn } from "../projects/machineNameIn.ts";
import { LiveProjects } from "../projects/projectCommands.ts";
import { AccountRow } from "./AccountRow.ts";
import {
  AccountState,
  accountRows,
  describeCheck,
  readingStatus,
  tellApart,
} from "./limitsView.ts";
import { PastResets } from "./PastResets.ts";
import { readLimitsAgain, ReadLimits, RefreshLimits } from "./readLimits.ts";

const Refresh = UiSchema.TaggedEnum({
  Idle: {},
  Running: {},
  Finished: {},
  Failed: {},
});

const Message = UiSchema.TaggedEnum({
  ChangedDetails: { key: Schema.String, open: Schema.Boolean },
  ToggledResets: {},
  Refreshed: {},
  Asked: { asked: Schema.Boolean },
  Received: { limits: Schema.Array(AccountLimits) },
  LostHub: {},
  Retried: {},
});

const pageClass = `limits-page ${clearsAppHeader} w-full px-4 py-5 text-sm max-xs:px-2 sm:px-8 sm:py-6`;

function NoLimits<M>(h: Html.H<M>) {
  return h.div
    .class("mx-auto flex max-w-md flex-col items-center gap-3 py-20 text-center")
    .children(
      Icon(h, GaugeIcon, "size-8 text-ink-muted"),
      h.h2.class("text-lg font-semibold").children("No plan limits found"),
      guideLink(h, "Find a missing plan", "limits.md#if-a-plan-is-missing"),
    );
}

export const LimitsView = Html.component({
  name: "LimitsPage",
  props: Schema.Struct({ owner: Schema.String }),
  model: Schema.Struct({
    refresh: Refresh,
    accounts: Schema.Array(AccountState),
    showsAllResets: Schema.Boolean,
  }),
  message: Message,
  queries: {
    fleet: fleetQuery,
    now: { query: Now, args: () => ({}) },
    limits: {
      query: ReadLimits,
      args: ({ props: { owner } }) => ({ owner }),
      onChange: (result) => {
        if (result.waiting) {
          return undefined;
        }

        if (AsyncResult.isSuccess(result)) {
          return Message.Received({ limits: result.value });
        }

        return AsyncResult.isFailure(result) ? Message.LostHub() : undefined;
      },
    },
    projects: { query: LiveProjects, args: ({ props: { owner } }) => ({ owner }) },
  },
})
  .make({
    init: () => ({ refresh: Refresh.Idle(), accounts: [], showsAllResets: false }),
    update: {
      ChangedDetails: ($, { key, open }) =>
        $.evolve({
          accounts: $.model.accounts.map((state) =>
            state.key === key ? { ...state, open } : state,
          ),
        }),
      ToggledResets: ($) => $.evolve({ showsAllResets: !$.model.showsAllResets }),
      Refreshed: ($) =>
        $.evolve({
          refresh: Refresh.Running(),
        }).run(Command.map(RefreshLimits.make({ owner: $.props.owner }), Message.Asked)),
      Asked: ($, { asked }) => (asked ? $.model : $.evolve({ refresh: Refresh.Failed() })),
      Received: ($, { limits }) => {
        const { refresh, accounts } = $.model;

        const finished =
          refresh._tag === "Running" && !limits.some(({ check }) => check === "reading");

        return $.evolve({
          accounts: accountRows(limits, accounts).map(({ state }) => state),
          refresh: finished
            ? Refresh.Finished()
            : refresh._tag === "Finished"
              ? Refresh.Idle()
              : refresh,
        });
      },
      LostHub: ($) =>
        $.model.refresh._tag === "Running" ? $.evolve({ refresh: Refresh.Failed() }) : $.model,
      Retried: ($) => $.run(readLimitsAgain.make({})),
    },
    view: (h, { refresh, accounts: previous, showsAllResets }) => {
      const { now, projects, fleet } = h.queries;
      const limits = loadedValue(h.queries.limits);

      const page = h.div.class(pageClass);

      const header = h.div.class("mb-4 flex flex-wrap items-center gap-x-5 gap-y-2");

      const heading = h.h1
        .attrs({ tabindex: "-1", autofocus: "" })
        .class("text-2xl font-semibold tracking-tight")
        .children("Limits");

      if (limits === null && AsyncResult.isFailure(h.queries.limits)) {
        return page.children(
          header.children(heading),
          h.div.class("flex flex-col items-center gap-3 py-16 text-ink-muted").children(
            h.p.attr("role", "alert").children("Unable to load plan limits."),
            Button(h, {
              disabled: h.queries.limits.waiting,
              focusableWhenDisabled: true,
              onPress: Message.Retried(),
            }).children("Try again"),
          ),
        );
      }

      if (limits === null || !AsyncResult.isSuccess(now)) {
        return page.children(header.children(heading), pageLoadingMark(h, "Hub"));
      }

      const outdated = RefreshNotice(h, {
        subject: "this page",
        results: [h.queries.limits],
        onRetry: Message.Retried(),
      });

      if (limits.length === 0) {
        return page.children(header.children(heading), outdated, NoLimits(h));
      }

      const names = {
        snapshot: AsyncResult.isSuccess(projects) ? projects.value : null,
        fleet: currentFleet(fleet),
      };

      const refreshing = refresh._tag === "Running";
      const failed = refresh._tag === "Failed";

      const hubUnavailable = isOutdated([h.queries.limits]);
      const machineName = (id: string) => machineNameIn(names, id);

      const ordered = accountRows(limits, previous);

      const places = tellApart(
        ordered.map(({ account }) => account),
        machineName,
      );

      const rows = ordered.map(({ account, state, outcome }, index) => ({
        place: places[index] ?? null,
        account,
        state,
        outcome,
        status: readingStatus(account, { now: now.value, hubUnavailable, outcome }),
      }));

      const marked = rows.some(
        ({ account, status }) =>
          !status.muted &&
          account.windows.some(
            (window) => paceWhenRead(window, account.readAt, now.value) !== null,
          ),
      );

      const describe = ({ account, outcome, place }: (typeof rows)[number]) => {
        const agent = agentNames[account.tool];

        return describeCheck(outcome, place === null ? agent : `${agent} on ${place}`);
      };

      const announcement = Refresh.match({
        Idle: () => null,
        Failed: () => "Couldn’t refresh",
        Running: () => "Checking plan limits.",
        Finished: () =>
          rows.flatMap((row) => describe(row)?.full ?? []).join(" ") ||
          "Finished checking plan limits.",
      })(refresh);

      return page.children(
        header.children(
          heading,
          marked &&
            !failed &&
            h.span
              .class("flex items-center gap-2 text-ink-muted")
              .children(
                h.span
                  .class("grid h-2.5 w-7 place-items-center rounded-sm bg-chip")
                  .children(h.span.class("-mt-1 h-4.5 w-0.5 bg-ink ring-2 ring-canvas")),
                "Time left",
              ),
          h.p
            .attr("role", "status")
            .class(failed ? "wrap-anywhere text-danger" : "sr-only")
            .children(announcement),
          Button(h, {
            className: "ms-auto",
            size: "compact",
            disabled: refreshing,
            focusableWhenDisabled: true,
            onPress: Message.Refreshed(),
          }).children(
            h.span
              .class("grid size-4 place-items-center")
              .children(refreshing ? Spinner(h) : Icon(h, RefreshCw, "size-3.5")),
            "Refresh",
          ),
        ),
        outdated,
        TooltipProvider(h, {
          props: {},
          view: () =>
            h.ul.class("grid grid-cols-1 gap-3").children(
              rows.map(({ account, status, place, state }) =>
                AccountRow(h, account, {
                  now: now.value,
                  status,
                  machineName,
                  place,
                  state,
                  onOpenChange: (open) => Message.ChangedDetails({ key: state.key, open }),
                }).key(state.key),
              ),
            ),
        }),
        PastResets(h, rows, { all: showsAllResets, onToggle: Message.ToggledResets() }),
      );
    },
  })
  .pipe(Component.provide(Now.layer));

export const LimitsPage = LimitsView.pipe(
  Component.provide([ReadLimits.layer, RefreshLimits.layer, LiveProjects.layer]),
);
