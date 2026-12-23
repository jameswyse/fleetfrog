import { Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html, HtmlSubscription } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { LiveFleet } from "#/rpc/Hub.ts";
import { CurrentSession } from "#/rpc/SessionService.ts";
import { pageEscape } from "#/ui/pageEscape.ts";

import { archivedCheckouts } from "../archive/archiveAvailability.ts";
import { findGridCell } from "./gridMessages.ts";
import { CellTab } from "./panel/CellPanel.ts";
import { headingId } from "./panel/PanelHeader.ts";
import { isAdmin } from "./panel/panelQueries.ts";
import { RepositoryPanel, repositoryPanelId } from "./panel/RepositoryPanel.ts";
import { RepositoryGrid, GridEvents } from "./RepositoryGrid.ts";
import { CurrentLayout } from "./RepositoryLayoutService.ts";
import { RepositorySelection } from "./RepositorySelection.ts";
import { RepositoryToolbar, ToolbarEvents } from "./RepositoryToolbar.ts";

import type { View } from "effect/ui";

function EmptyState<M>(h: Html.H<M>, title: string, content: View.Children<M, never>) {
  return h.div
    .class("mx-auto max-w-md px-4 py-24 text-center")
    .children(
      h.h1.class("text-lg font-semibold").children(title),
      h.div.class("mt-2 text-sm text-ink-muted").children(content),
    );
}

const Message = UiSchema.TaggedEnum({
  ...ToolbarEvents,
  ...GridEvents,
  ChoseTab: { tab: CellTab },
  ChosePath: { path: Schema.String },
  Closed: {},
  ClearedSelection: { selection: RepositorySelection },
  ChangedViewport: { narrow: Schema.Boolean },
});

export const EscapeSelection = pageEscape(
  "EscapeSelection",
  Message.Closed(),
  (page) => page.dataset.repositoryOpen === "fullscreen",
);

class ScrollToCell extends Command.Service<ScrollToCell>()("web/ScrollToCell", {
  args: { selection: RepositorySelection },
}) {
  static readonly layer = this.toLayer(({ selection }) =>
    Effect.sync(() => {
      findGridCell(selection)?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }),
  );
}

class FocusFullScreenPanel extends Command.Service<FocusFullScreenPanel>()(
  "web/FocusFullScreenPanel",
  {
    args: {},
  },
) {
  static readonly layer = this.toLayer(() =>
    Effect.sync(() => {
      if (!document.activeElement?.closest("#" + repositoryPanelId)) {
        document.getElementById(headingId)?.focus();
      }
    }),
  );
}

class RestoreGridFocus extends Command.Service<RestoreGridFocus>()("web/RestoreGridFocus", {
  args: { selection: RepositorySelection },
}) {
  static readonly layer = this.toLayer(({ selection }) =>
    Effect.sync(() => {
      const active = document.activeElement;

      if (active === document.body || active?.closest("#" + repositoryPanelId)) {
        const target =
          findGridCell(selection) ??
          document.querySelector<HTMLElement>(
            '[data-fills-viewport] :is(input[type="search"], button)',
          );

        target?.focus();
      }
    }),
  );
}

function selectedCell({ search }: Extract<AppRoute, { _tag: "Repositories" }>) {
  return search.repo === undefined
    ? null
    : { repository: search.repo, machine: search.machine ?? null };
}

export const RepositoriesPage = Html.component({
  name: "RepositoriesPage",
  props: Schema.Struct({ route: AppRoute.subset(["Repositories"]) }),
  model: Schema.Struct({ narrow: Schema.Boolean }),
  message: Message,
  queries: {
    hub: { query: LiveFleet, args: () => ({}) },
    session: { query: CurrentSession, args: () => ({}) },
    layout: { query: CurrentLayout, args: () => ({}) },
  },
})
  .make({
    init: () => ({ narrow: false }),
    onPropsChange: ({ route }, previous) => {
      const selection = selectedCell(previous.route);

      return selection !== null && route.search.repo === undefined
        ? Message.ClearedSelection({ selection })
        : undefined;
    },
    subscriptions: () => [
      HtmlSubscription.onMediaQuery("(width < 64rem)", (narrow) =>
        Message.ChangedViewport({ narrow }),
      ),
    ],
    update: {
      ChangedViewport: ($, { narrow }) => {
        const next = $.evolve({ narrow });

        return narrow && $.props.route.search.repo !== undefined
          ? next.run(FocusFullScreenPanel.make().pipe(Command.asNoop))
          : next;
      },
      ChoseMode: ($, { mode }) =>
        $.run(
          Router.patchSearch(
            AppRoute,
            $.props.route,
            {
              mode: mode === "git" ? undefined : mode,
            },
            { history: "push" },
          ).pipe(Command.asNoop),
        ),
      Searched: ($, { query }) =>
        $.run(
          Router.patchSearch(AppRoute, $.props.route, { q: query || undefined }).pipe(
            Command.asNoop,
          ),
        ),
      Filtered: ($, { filter }) =>
        $.run(
          Router.patchSearch(AppRoute, $.props.route, {
            filter: filter === "all" ? undefined : filter,
          }).pipe(Command.asNoop),
        ),
      Selected: ($, { selection, history }) =>
        $.run(
          Router.patchSearch(
            AppRoute,
            $.props.route,
            {
              repo: selection.repository,
              machine: selection.machine ?? undefined,
              path: undefined,
            },
            { history },
          ).pipe(Command.asNoop),
        ).run(ScrollToCell.make({ selection }).pipe(Command.asNoop)),
      ChoseTab: ($, { tab }) =>
        $.run(
          Router.patchSearch(AppRoute, $.props.route, {
            tab: tab === "about" ? tab : undefined,
          }).pipe(Command.asNoop),
        ),
      ChosePath: ($, { path }) =>
        $.run(
          Router.patchSearch(AppRoute, $.props.route, { path, tab: undefined }).pipe(
            Command.asNoop,
          ),
        ),
      ClearedSelection: ($, { selection }) =>
        $.run(RestoreGridFocus.make({ selection }).pipe(Command.asNoop)),
      Closed: ($) =>
        $.run(
          Router.patchSearch(
            AppRoute,
            $.props.route,
            {
              repo: undefined,
              machine: undefined,
              path: undefined,
              tab: undefined,
            },
            { history: "push" },
          ).pipe(Command.asNoop),
        ),
    },
    view: (h, { narrow }) => {
      const { hub, session, layout } = h.queries;
      const state = AsyncResult.isSuccess(hub) ? hub.value : null;

      if (!state?.snapshot) {
        if (state?.status === "Outdated") {
          return EmptyState(h, "FleetFrog was updated", [
            "Reload the page to see your repositories.",
          ]);
        }

        return state?.status === "Reconnecting"
          ? EmptyState(h, "Can't reach the hub", [
              "The dashboard will reconnect as soon as the hub is running again.",
            ])
          : EmptyState(h, "Connecting to the hub…", ["Loading your fleet."]);
      }

      const { fleet, receivedAt } = state.snapshot;

      if (fleet.machines.length === 0) {
        return EmptyState(
          h,
          "No machines yet",
          isAdmin(session)
            ? [
                "Pair a development machine and its repositories will appear here.",
                h.div
                  .class("mt-5")
                  .children(
                    h.a
                      .attr("href", AppRoute.Pair.href({}))
                      .class(
                        "inline-flex min-h-9 items-center rounded-md bg-accent px-3 text-sm font-medium text-accent-ink hover:bg-accent-hover",
                      )
                      .children("Add machine"),
                  ),
              ]
            : ["Once an admin pairs a development machine, its repositories will appear here."],
        );
      }

      if (!AsyncResult.isSuccess(layout)) {
        return h.p
          .attr("role", "status")
          .class("p-6 text-sm text-ink-muted")
          .children("Loading your fleet.");
      }

      const { search } = h.props.route;

      const selection = selectedCell(h.props.route);

      const props = {
        fleet,
        layout: layout.value,
        history:
          AsyncResult.isSuccess(session) && session.value._tag === "SignedIn"
            ? { owner: session.value.user.id, mode: search.mode ?? ("git" as const) }
            : undefined,
        live: state.status === "Live",
        filter: search.filter ?? ("all" as const),
        query: search.q ?? "",
      };

      const page =
        selection === null
          ? h.div
          : h.div
              .attr("data-repository-open", narrow ? "fullscreen" : "sidebar")
              .onMount(EscapeSelection({}));

      return page
        .attr("data-fills-viewport", "")
        .class("flex min-h-0 flex-1 flex-col lg:flex-row")
        .children(
          h.div.class("flex min-h-0 min-w-0 flex-1 flex-col gap-3 px-4 pt-3 sm:px-6").children(
            h.h1.class("sr-only").children("Repos"),
            RepositoryToolbar(h, {
              key: "toolbar",
              props: {
                ...props,
                archived: isAdmin(session) ? archivedCheckouts(fleet).length : 0,
                covered: narrow && selection !== null,
              },
              onEmit: {
                ChoseMode: Message.ChoseMode,
                Searched: Message.Searched,
                Filtered: Message.Filtered,
              },
            }),
            RepositoryGrid(h, {
              key: "grid",
              props: { ...props, selection },
              onEmit: { Selected: Message.Selected },
            }),
          ),
          RepositoryPanel(h, {
            key: "panel",
            props: {
              fleet,
              receivedAt,
              selection,
              path: search.path ?? null,
              tab: search.tab ?? "working-trees",
            },
            onEmit: {
              Selected: ({ repository, machine }) =>
                Message.Selected({ selection: { repository, machine }, history: "push" }),
              ChoseTab: Message.ChoseTab,
              ChosePath: Message.ChosePath,
              Closed: () => Message.Closed(),
            },
          }),
        );
    },
  })
  .pipe(
    Component.provide(ScrollToCell.layer),
    Component.provide(FocusFullScreenPanel.layer),
    Component.provide(RestoreGridFocus.layer),
  );
