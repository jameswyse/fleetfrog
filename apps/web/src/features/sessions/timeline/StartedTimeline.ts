import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { MachineIcons } from "#/rpc/Hub.ts";
import { isOutdated, keepLoaded, loadedValue } from "#/rpc/keepLoaded.ts";
import { Button } from "#/ui/Button.ts";
import { paneLoadingMark } from "#/ui/Loading.ts";
import { plural } from "#/ui/plural.ts";
import { Count } from "@fleetfrog/protocol/domain/count";
import { HistoryTool, ProjectId, SessionId } from "@fleetfrog/protocol/domain/history";

import { openedFrom } from "../../projects/openedFrom.ts";
import { LiveProjects } from "../../projects/projectCommands.ts";
import { plusMeaning } from "../../usage/usageLabels.ts";
import { describeFailure, failureOf } from "../sessionFailure.ts";
import { loadedPlaces, noPlaces } from "../sessionList.ts";
import { ReadPromptTotals, ReadStartedTotals, refreshReader } from "../sessionQueries.ts";
import { sessionGroups } from "./sessionGroups.ts";
import { sessionName, startedTable } from "./StartedTable.ts";
import { briefCost } from "./timelineLabels.ts";

const Message = UiSchema.TaggedEnum({ RequestedMore: {}, Retried: {} });
type Message = typeof Message.Type;

const rowsPerPage = 200;

export const StartedTimeline = Html.component({
  name: "StartedTimeline",
  props: Schema.Struct({
    owner: Schema.String,
    purges: Count,
    session: SessionId,
    tool: HistoryTool,
    machine: Schema.String,
    project: Schema.NullOr(ProjectId),
  }),
  model: Schema.Struct({ limit: Count }),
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
    init: () => ({ limit: rowsPerPage }),
    update: {
      RequestedMore: ($) => {
        const { limit } = $.model;
        const first = loadedValue($.queries.started)?.[limit];
        const next = $.evolve({ limit: limit + rowsPerPage });

        return first === undefined
          ? next
          : next.run(HtmlCommand.focus(sessionName.at(first.session), () => Component.noop));
      },
      Retried: ($) => $.run(refreshReader.make({})),
    },
    view: (h, { limit }) => {
      const { tool, machine, project } = h.props;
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

      const left = started.value.length - limit;

      return h.div.class("@container space-y-4").children(
        h.p
          .key("note")
          .class("max-w-prose text-xs text-pretty text-ink-muted")
          .children(
            "Each group has its own scale. A new group starts after 5 minutes with no started sessions running. Started sessions include waits between prompts. This session shows only time spent working in each group.",
            started.value.some(({ cost }) => briefCost(cost).minimum) && ` ${plusMeaning}`,
          ),
        isOutdated([h.queries.started]) &&
          h.p
            .key("outdated")
            .class("text-ink-muted")
            .children("These sessions couldn’t be refreshed. They may be out of date."),
        startedTable(h, {
          groups: sessionGroups(started.value, prompts.value),
          limit,
          own: { tool, machine },
          places,
          icons: loadedValue(h.queries.icons) ?? [],
          within: openedFrom(project),
        }),
        left > 0 &&
          Button(h, { onPress: Message.RequestedMore() })
            .key("more")
            .children(`Show more, ${plural(left, "session")} left`),
      );
    },
  })
  .pipe(Component.provide([LiveProjects.layer, ReadStartedTotals.layer, ReadPromptTotals.layer]));
