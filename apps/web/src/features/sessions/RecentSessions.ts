import { Array, Effect, Order, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, Query } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { ClientError, OwnerClient } from "#/rpc/OwnerClient.ts";
import { forwardLink } from "#/ui/forwardLink.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { ProjectId, SessionList, type ListedSession } from "@fleetfrog/protocol/domain/history";

import { Snapshot } from "../projects/directoryModel.ts";
import { agentNames, instant, machineName, sessionPlaces, sessionTitle } from "./sessionsView.ts";

import type { SessionPlaces } from "./sessionsView.ts";

const shown = 5;

const latestActivity = Order.mapInput(
  Order.flip(Order.String),
  ({ activeAt }: ListedSession) => activeAt ?? "",
);

class ReadRecentSessions extends Query.Service<ReadRecentSessions>()("Sessions/recent", {
  args: { owner: Schema.String, project: ProjectId },
  success: SessionList.fields.sessions,
  error: ClientError,
  staleTime: "30 seconds",
  refetchInterval: "30 seconds",
  idleTimeToLive: 0,
}) {
  static readonly layer = this.toLayer(({ owner, project }) =>
    OwnerClient.use((api) =>
      api.request(owner, (client) => client("Sessions", { projects: [project], subagents: false })),
    ).pipe(Effect.map(({ sessions }) => Array.take(Array.sort(sessions, latestActivity), shown))),
  );
}

function recentRow(h: Html.H<never>, item: ListedSession, places: SessionPlaces) {
  const { session, tool, machine, reply } = item;
  const active = instant(item.activeAt);

  return h.li.key(session).children(
    h.a
      .attr("href", AppRoute.Session.href({ params: { session } }))
      .class(
        "group grid gap-x-5 gap-y-0.5 px-4 py-3 hover:bg-surface-raised focus-visible:-outline-offset-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:px-5",
      )
      .children(
        h.span.class("grid min-w-0 gap-y-0.5").children(
          h.span
            .attr("dir", "auto")
            .class("truncate font-semibold group-hover:text-accent-text")
            .children(sessionTitle(item)),
          h.span
            .attr("dir", "auto")
            .class("truncate text-[13px] text-ink-muted")
            .children(reply?.trim() || "No reply yet"),
        ),
        h.span
          .class(
            "flex min-w-0 justify-between gap-x-3 text-[13px] text-ink-muted sm:flex-col sm:text-end",
          )
          .children(
            h.span
              .class("shrink-0 tabular-nums")
              .children(
                active === null
                  ? "Last activity unknown"
                  : RelativeTime(h, { key: session, props: { at: active } }),
              ),
            h.span
              .class("truncate")
              .children(`${agentNames[tool]} on ${machineName(places, machine)}`),
          ),
      ),
  );
}

export const RecentSessions = Html.component({
  name: "RecentSessions",
  props: Schema.Struct({ owner: Schema.String, project: ProjectId, snapshot: Snapshot }),
  model: Schema.Null,
  message: Schema.Never,
  queries: {
    recent: {
      query: ReadRecentSessions,
      args: ({ props: { owner, project } }) => ({ owner, project }),
    },
  },
})
  .make({
    init: () => null,
    update: () => null,
    view: (h) => {
      const { project, snapshot } = h.props;
      const { recent } = h.queries;
      const sessions = AsyncResult.getOrElse(recent, () => null);
      const places = sessionPlaces(snapshot);

      const status = AsyncResult.isFailure(recent)
        ? "Unable to load the latest sessions. FleetFrog will try again within a minute."
        : null;

      return h.section
        .class("space-y-2")
        .children(
          h.div
            .class("flex min-h-9 items-center text-sm")
            .children(
              h.h3.class("font-semibold").children("Recent sessions"),
              forwardLink(
                h,
                AppRoute.Sessions.href({ search: { projects: [project] } }),
                "Browse sessions",
              ),
            ),
          AsyncResult.isInitial(recent) &&
            h.p
              .class(
                "grid min-h-83 place-items-center rounded-xl border border-line bg-surface text-sm text-ink-muted",
              )
              .children("Loading sessions…"),
          sessions !== null &&
            sessions.length > 0 &&
            h.ul
              .class(
                "divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface",
              )
              .children(sessions.map((item) => recentRow(h, item, places))),
          sessions?.length === 0 &&
            h.p
              .class("rounded-xl border border-dashed border-line px-5 py-4 text-ink-muted")
              .children(
                "No sessions yet. A session joins this project when it starts in a linked repository or folder.",
              ),
          h.p.attr("role", "status").class("text-sm text-ink-muted empty:hidden").children(status),
        );
    },
  })
  .pipe(Component.provide(ReadRecentSessions.layer));
