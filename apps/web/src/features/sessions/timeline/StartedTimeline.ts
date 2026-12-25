import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { SessionOrigin } from "#/app/routes.ts";
import { MachineIcons } from "#/rpc/Hub.ts";
import { isOutdated, keepLoaded, loadedValue } from "#/rpc/keepLoaded.ts";
import { Button } from "#/ui/Button.ts";
import { paneLoadingMark } from "#/ui/Loading.ts";
import { plural } from "#/ui/plural.ts";
import { Count } from "@fleetfrog/protocol/domain/count";
import { HistoryTool, SessionId } from "@fleetfrog/protocol/domain/history";

import { LiveProjects } from "../../projects/projectCommands.ts";
import { plusMeaning } from "../../usage/usageLabels.ts";
import { describeFailure, failureOf } from "../sessionFailure.ts";
import { loadedPlaces, noPlaces } from "../sessionList.ts";
import { ReadPromptTotals, ReadStartedTotals, refreshReader } from "../sessionQueries.ts";
import { sessionGroups, sessionRows } from "./sessionGroups.ts";
import { sessionName, startedTable } from "./StartedTable.ts";
import { briefCost } from "./timelineLabels.ts";

import type { PromptTotals, StartedTotals } from "@fleetfrog/protocol/domain/history";

const Message = UiSchema.TaggedEnum({
  Toggled: { session: SessionId },
  ToggledAll: {},
  RequestedMore: {},
  Retried: {},
});
type Message = typeof Message.Type;

const Model = Schema.Struct({ limit: Count, opened: Schema.Array(SessionId) });

const rowsPerPage = 200;

function shownSessions(
  started: StartedTotals | null,
  prompts: PromptTotals | null,
  { opened }: typeof Model.Type,
) {
  const open = new Set(opened);

  const groups = sessionGroups(started ?? [], prompts ?? []).map((group) => ({
    group,
    rows: sessionRows(group.sessions, ({ session }) => open.has(session.session)),
  }));

  const starters = [...new Set((started ?? []).flatMap(({ startedBy }) => startedBy ?? []))];

  return {
    groups,
    rows: groups.flatMap(({ rows }) => rows),
    starters,
    open,
    allOpen: starters.every((session) => open.has(session)),
  };
}

export const StartedTimeline = Html.component({
  name: "StartedTimeline",
  props: Schema.Struct({
    owner: Schema.String,
    purges: Count,
    session: SessionId,
    tool: HistoryTool,
    machine: Schema.String,
    within: SessionOrigin,
  }),
  model: Model,
  message: Message,
  queries: {
    projects: { query: LiveProjects, args: ({ props }) => ({ owner: props.owner }) },
    icons: { query: MachineIcons, args: () => ({}) },
    started: {
      query: ReadStartedTotals,
      args: ({ props: { owner, purges, session } }) => ({ owner, purges, session }),
    },
    prompts: {
      query: ReadPromptTotals,
      args: ({ props: { owner, purges, session } }) => ({ owner, purges, session }),
    },
  },
})
  .make({
    init: () => ({ limit: rowsPerPage, opened: [] }),
    update: {
      RequestedMore: ($) => {
        const { limit } = $.model;
        const { started, prompts } = $.queries;
        const { rows } = shownSessions(loadedValue(started), loadedValue(prompts), $.model);
        const first = rows[limit]?.row.session;
        const next = $.evolve({ limit: limit + rowsPerPage });

        return first === undefined
          ? next
          : next.run(HtmlCommand.focus(sessionName.at(first.session), () => Component.noop));
      },
      Toggled: ($, { session }) => {
        const { opened, limit } = $.model;

        if (opened.includes(session)) {
          return $.evolve({ opened: opened.filter((other) => other !== session) });
        }

        const started = loadedValue($.queries.started);
        const next = { opened: [...opened, session], limit };
        const { rows } = shownSessions(started, null, $.model);
        const revealed = shownSessions(started, null, next).rows.length - rows.length;

        return $.evolve({ ...next, limit: limit + revealed });
      },
      ToggledAll: ($) => {
        const { starters, allOpen } = shownSessions(loadedValue($.queries.started), null, $.model);

        return $.evolve({ opened: allOpen ? [] : starters });
      },
      Retried: ($) => $.run(refreshReader.make({})),
    },
    view: (h, model) => {
      const { limit } = model;
      const { tool, machine, within } = h.props;
      const started = keepLoaded(h.queries.started);
      const prompts = keepLoaded(h.queries.prompts);
      const failure = failureOf(started, prompts);
      const places = loadedPlaces(h.queries.projects) ?? noPlaces;

      if (failure !== undefined) {
        return h.div
          .class("space-y-3")
          .children(
            h.p
              .attr("role", "alert")
              .children(describeFailure(failure, "load the sessions it started")),
            Button(h, { onPress: Message.Retried() }).children("Try again"),
          );
      }

      if (!AsyncResult.isSuccess(started) || !AsyncResult.isSuccess(prompts)) {
        return paneLoadingMark(h);
      }

      if (started.value.length === 0) {
        return h.p.class("text-ink-muted").children("This session didn’t start any others.");
      }

      const { groups, rows, starters, open, allOpen } = shownSessions(
        started.value,
        prompts.value,
        model,
      );

      const left = rows.length - limit;

      return h.div.class("@container space-y-4").children(
        h.p
          .key("note")
          .class("max-w-prose text-xs text-pretty text-ink-muted")
          .children(
            "Bars show when each session was working. Each group has its own scale, and a new one starts after 5 minutes with no started sessions running.",
            started.value.some(({ cost }) => briefCost(cost).minimum) && ` ${plusMeaning}`,
          ),
        isOutdated([h.queries.started]) &&
          h.p
            .key("outdated")
            .class("text-ink-muted")
            .children("These sessions couldn’t be refreshed. They may be out of date."),
        starters.length > 0 &&
          Button(h, { size: "compact", onPress: Message.ToggledAll() })
            .key("nested")
            .children(allOpen ? "Hide nested sessions" : "Show nested sessions"),
        startedTable(h, {
          groups,
          limit,
          nests: starters.length > 0,
          isOpen: (session) => open.has(session),
          onToggle: (session) => Message.Toggled({ session }),
          own: { tool, machine },
          places,
          icons: loadedValue(h.queries.icons) ?? [],
          within,
        }),
        left > 0 &&
          Button(h, { onPress: Message.RequestedMore() })
            .key("more")
            .children(`Show more, ${plural(left, "session")} left`),
      );
    },
  })
  .pipe(Component.provide([LiveProjects.layer, ReadStartedTotals.layer, ReadPromptTotals.layer]));
