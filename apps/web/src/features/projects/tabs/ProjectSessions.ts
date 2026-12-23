import { Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { isNextRefused, keepLoadedPages, loadedValue } from "#/rpc/keepLoaded.ts";
import { Button } from "#/ui/Button.ts";
import { forwardLink } from "#/ui/forwardLink.ts";
import { paneLoadingMark } from "#/ui/Loading.ts";
import { RefreshNotice } from "#/ui/RefreshNotice.ts";
import { Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { ProjectId, SessionId } from "@fleetfrog/protocol/domain/history";
import { defaultSessionsView } from "@fleetfrog/protocol/domain/preferences";

import { emptyPanel, showMore } from "../../overview/overviewFeedback.ts";
import { CurrentPreferences } from "../../preferences/PreferencesService.ts";
import { sessionDaySection } from "../../sessions/sessionDaySection.ts";
import { describeFailure, failureOf } from "../../sessions/sessionFailure.ts";
import { listArgs, loadedPlaces, noPlaces, noText } from "../../sessions/sessionList.ts";
import { ListSessions, Purges, refreshSessions, Today } from "../../sessions/sessionQueries.ts";
import { sessionDays } from "../../sessions/sessionsView.ts";
import { OpenedSessions, toggleOpened } from "../../sessions/SessionTree.ts";
import { LiveProjects } from "../projectCommands.ts";

const Message = UiSchema.TaggedEnum({
  ToggledSession: { session: SessionId },
  RequestedMore: {},
  Retried: {},
});

const sessionsRoute = (project: typeof ProjectId.Type) =>
  AppRoute.Sessions({ search: { projects: [project] } });

export const ProjectSessions = Html.component({
  name: "ProjectSessions",
  props: Schema.Struct({ owner: Schema.String, project: ProjectId }),
  model: Schema.Struct({ opened: OpenedSessions }),
  message: Message,
  queries: {
    projects: { query: LiveProjects, args: ({ props: { owner } }) => ({ owner }) },
    day: { query: Today, args: () => ({}) },
    preferences: { query: CurrentPreferences, args: () => ({}) },
    purges: { query: Purges, args: ({ props: { owner } }) => ({ owner }) },
    sessions: {
      query: ListSessions,
      args: ({ props: { owner, project }, queries }) =>
        listArgs(
          {
            owner,
            route: sessionsRoute(project),
            text: noText,
            purges: loadedValue(queries.purges),
          },
          queries,
        ),
    },
  },
})
  .make({
    init: () => ({ opened: [] }),
    update: {
      ToggledSession: ($, { session }) =>
        $.evolve({ opened: (opened) => toggleOpened(opened, session) }),
      RequestedMore: ($) => $.loadMore("sessions"),
      Retried: ($) => $.run(refreshSessions.make({})),
    },
    view: (h, { opened }) => {
      const { owner, project } = h.props;
      const { projects, day: today, preferences, purges: purged } = h.queries;
      const sessions = keepLoadedPages(h.queries.sessions, ({ before }) => before !== null);
      const list = loadedValue(sessions);
      const day = loadedValue(today);
      const purges = loadedValue(purged);

      const filter = listArgs(
        { owner, route: sessionsRoute(project), text: noText, purges },
        { projects, day: today },
      )?.filter;

      const failure =
        list !== null && isNextRefused(list) ? new Denied() : failureOf(purged, sessions);

      const section = h.section.class("@container space-y-4");

      if (failure !== undefined && (list === null || failure?._tag === "Denied")) {
        return section.children(
          h.div
            .class(emptyPanel)
            .children(
              h.p.attr("role", "alert").children(describeFailure(failure, "load sessions")),
              Button(h, { onPress: Message.Retried() }).children("Try again"),
            ),
        );
      }

      if (list === null || day === null || purges === null || filter === undefined) {
        return section.children(paneLoadingMark(h));
      }

      const { hiddenColumns, ...view } = loadedValue(preferences)?.sessions ?? defaultSessionsView;
      const days = sessionDays(list.items, day);

      return section.children(
        h.div
          .class("flex min-h-9 items-center")
          .children(
            h.h3.class("font-semibold").children("Sessions"),
            forwardLink(h, AppRoute.print(sessionsRoute(project)), "Open in Sessions"),
          ),
        RefreshNotice(h, {
          subject: "the session list",
          results: [h.queries.sessions],
          onRetry: Message.Retried(),
        }),
        list.items.length === 0
          ? h.p
              .class("rounded-xl border border-dashed border-line px-5 py-4 text-ink-muted")
              .children("No sessions yet. Start one in a linked repository or folder.")
          : days.map((group, index) =>
              sessionDaySection(h, group, {
                day,
                heading: "h4",
                complete: index < days.length - 1 || list.more._tag === "End",
                branch: {
                  owner,
                  purges,
                  filter,
                  places: loadedPlaces(projects) ?? noPlaces,
                  text: noText,
                  view: { ...view, hiddenColumns: [...hiddenColumns, "project"] },
                  opened,
                  onToggle: (session) => Message.ToggledSession({ session }),
                },
              }),
            ),
        showMore(h, {
          more: list.more,
          label: "Show more sessions",
          describe: (error) => describeFailure(error, "load more sessions"),
          onPress: Message.RequestedMore(),
        }),
      );
    },
  })
  .pipe(Component.provide([LiveProjects.layer, Today.layer, Purges.layer, ListSessions.layer]));
