import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { isOutdated, keepLoaded, loadedValue } from "#/rpc/keepLoaded.ts";
import { agentNames } from "#/ui/agentNames.ts";
import { Button, Spinner } from "#/ui/Button.ts";
import { plural } from "#/ui/plural.ts";
import { Count } from "@fleetfrog/protocol/domain/count";
import { HistoryTool, SessionId } from "@fleetfrog/protocol/domain/history";

import { LiveProjects } from "../../projects/projectCommands.ts";
import { plusMeaning } from "../../usage/usageLabels.ts";
import { describeFailure, failureOf } from "../sessionFailure.ts";
import { loadedPlaces, noPlaces } from "../sessionList.ts";
import { ReadPromptTotals, ReadStartedTotals, refreshReader } from "../sessionQueries.ts";
import { machineName } from "../sessionsView.ts";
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
  }),
  model: Schema.Struct({ limit: Count }),
  message: Message,
  queries: {
    projects: { query: LiveProjects, args: ({ props }) => ({ owner: props.owner }) },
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
      const { tool, machine } = h.props;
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
        return h.p
          .class("flex items-center gap-2 text-ink-muted")
          .children(Spinner(h), "Loading sessions…");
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
            "Each group has its own scale, and a new one starts after 5 minutes with no started session running. A started session’s time includes any wait between its prompts. This session’s row leaves out its work between groups. Its cost, if known, is at the top of the page.",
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
          where: `${agentNames[tool]} on ${machineName(places, machine)}`,
          places,
        }),
        left > 0 &&
          Button(h, { onPress: Message.RequestedMore() })
            .key("more")
            .children(`Show more, ${plural(left, "session")} left`),
      );
    },
  })
  .pipe(Component.provide([LiveProjects.layer, ReadStartedTotals.layer, ReadPromptTotals.layer]));
