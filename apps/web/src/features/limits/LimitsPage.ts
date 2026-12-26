import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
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
import { sectionHeading, unclippedBody } from "#/ui/sectionBand.ts";
import { AccountLimits, paceWhenRead } from "@fleetfrog/protocol/domain/limits";

import { machineNameIn } from "../projects/machineNameIn.ts";
import { LiveProjects } from "../projects/projectCommands.ts";
import { accountColumns, AccountRow, limitColumns } from "./AccountRow.ts";
import {
  AccountState,
  accountRows,
  describeCheck,
  machineNames,
  readingStatus,
  tellApart,
} from "./limitsView.ts";
import { readLimitsAgain, ReadLimits, RefreshLimits } from "./readLimits.ts";

const Refresh = UiSchema.TaggedEnum({
  Idle: {},
  Running: {},
  Finished: {},
  Failed: {},
});

const Message = UiSchema.TaggedEnum({
  ToggledAccount: { key: Schema.String },
  Refreshed: {},
  Asked: { asked: Schema.Boolean },
  Received: { limits: Schema.Array(AccountLimits) },
  LostHub: {},
  Retried: {},
});

const pageClass = `${clearsAppHeader} w-full px-4 py-5 text-sm max-xs:px-2 sm:px-8 sm:py-6`;

function NoLimits<M>(h: Html.H<M>) {
  return h.div
    .class("mx-auto flex max-w-md flex-col items-center gap-3 py-20 text-center")
    .children(
      Icon(h, GaugeIcon, "size-8 text-ink-muted"),
      h.h2.class("text-lg font-semibold").children("No plan limits found"),
      h.p
        .class("text-ink-muted")
        .children(
          "Limits appear here for Claude Code, Codex and Grok Build plans you’ve used in the last week, and for Antigravity plans that T3 Code shows. Their machines need to allow sessions.",
        ),
      guideLink(h, "Find a missing plan", "limits.md#if-a-plan-is-missing"),
    );
}

export const LimitsView = Html.component({
  name: "LimitsPage",
  props: Schema.Struct({ owner: Schema.String }),
  model: Schema.Struct({
    refresh: Refresh,
    accounts: Schema.Array(AccountState),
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
    init: () => ({ refresh: Refresh.Idle(), accounts: [] }),
    update: {
      ToggledAccount: ($, { key }) =>
        $.evolve({
          accounts: $.model.accounts.map((state) =>
            state.key === key ? { ...state, open: !state.open } : state,
          ),
        }),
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
    view: (h, { refresh, accounts: previous }) => {
      const { now, projects, fleet } = h.queries;
      const limits = loadedValue(h.queries.limits);

      const page = h.div
        .class(pageClass)
        .children(
          h.h1.attrs({ tabindex: "-1", autofocus: "" }).class("sr-only").children("Limits"),
        );

      if (limits === null && AsyncResult.isFailure(h.queries.limits)) {
        return page.children(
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
        return page.children(pageLoadingMark(h));
      }

      const outdated = RefreshNotice(h, {
        subject: "this page",
        results: [h.queries.limits],
        onRetry: Message.Retried(),
      });

      if (limits.length === 0) {
        return page.children(outdated, NoLimits(h));
      }

      const names = {
        snapshot: AsyncResult.isSuccess(projects) ? projects.value : null,
        fleet: currentFleet(fleet),
      };

      const refreshing = refresh._tag === "Running";
      const failed = refresh._tag === "Failed";

      const hubUnavailable = isOutdated([h.queries.limits]);
      const machineName = (id: string) => machineNameIn(names, id);

      const rows = accountRows(limits, previous).map(({ account, state, outcome }) => ({
        account,
        state,
        outcome,
        status: readingStatus(account, { now: now.value, hubUnavailable, outcome }),
      }));

      const accounts = rows.map(({ account }) => account);

      const marked = rows.some(
        ({ account, status }) =>
          !status.muted &&
          account.windows.some(
            (window) => paceWhenRead(window, account.readAt, now.value) !== null,
          ),
      );

      const describe = ({ account, outcome }: (typeof rows)[number]) => {
        const place = tellApart(account, accounts, machineName);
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
        outdated,
        h.div.class("@container").children(
          h.div
            .class(
              `${sectionHeading} ${accountColumns} min-h-10.5 px-4 text-[0.8125rem] font-medium max-xs:px-2 sm:px-5 @max-[62rem]:grid`,
            )
            .children(
              h.span.attr("aria-hidden", "true").class("@max-[62rem]:hidden").children("Account"),
              h.div.class(`${limitColumns} flex items-center justify-between gap-y-1`).children(
                h.span.attr("aria-hidden", "true").class("@max-[42rem]:hidden").children("Limit"),
                h.div.class("col-span-2 flex flex-wrap items-center gap-x-4").children(
                  h.span.attr("aria-hidden", "true").class("@max-[42rem]:hidden").children("Used"),
                  marked &&
                    !failed &&
                    h.span
                      .attr("aria-hidden", "true")
                      .class("flex items-center gap-1.5 font-normal")
                      .children(h.span.class("h-3 w-0.5 bg-ink"), "Time passed"),
                  h.p
                    .attr("role", "status")
                    .class(failed ? "wrap-anywhere text-danger" : "sr-only")
                    .children(announcement),
                ),
                h.span.attr("aria-hidden", "true").class("@max-[42rem]:hidden").children("Resets"),
                Button(h, {
                  tone: "quiet",
                  size: "compact",
                  className: "-me-2.5 shrink-0 justify-self-end",
                  disabled: refreshing,
                  focusableWhenDisabled: true,
                  onPress: Message.Refreshed(),
                }).children(
                  h.span
                    .class("grid size-4 place-items-center")
                    .children(refreshing ? Spinner(h) : Icon(h, RefreshCw, "size-3.5")),
                  h.span.class("@max-[16rem]:sr-only").children("Refresh"),
                ),
              ),
            ),
          h.ul.class(`${unclippedBody} divide-y divide-line px-4 max-xs:px-2 sm:px-5`).children(
            rows.map(({ account, status, state: { key, open } }) =>
              AccountRow(h, account, {
                now: now.value,
                status,
                machineName,
                place:
                  tellApart(account, accounts, machineName) ?? machineNames(account, machineName),
                open,
                onToggle: Message.ToggledAccount({ key }),
              }).key(key),
            ),
          ),
        ),
      );
    },
  })
  .pipe(Component.provide(Now.layer));

export const LimitsPage = LimitsView.pipe(
  Component.provide([ReadLimits.layer, RefreshLimits.layer, LiveProjects.layer]),
);
