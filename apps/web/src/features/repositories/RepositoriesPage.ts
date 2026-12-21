import { Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Mount, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { LiveFleet } from "#/rpc/Hub.ts";
import { CurrentSession } from "#/rpc/SessionService.ts";

import { CurrentLayout } from "../projects/RepositoryLayoutService.ts";
import { RepositoryGrid, GridEvents } from "./RepositoryGrid.ts";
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
  Closed: {},
});

const EscapeSelection = Mount.makeStream("EscapeSelection", { args: {} }, (page: HTMLElement) =>
  Stream.fromEventListener<KeyboardEvent>(window, "keydown").pipe(
    Stream.filter(
      (event) =>
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !event.isComposing &&
        // oxlint-disable-next-line typescript/no-deprecated -- Safari can end composition with 229 after isComposing clears.
        event.keyCode !== 229 &&
        event.target instanceof Node &&
        page.contains(event.target),
    ),
    Stream.map(() => Message.Closed()),
  ),
);

export const RepositoriesPage = Html.component({
  name: "RepositoriesPage",
  props: Schema.Struct({ route: AppRoute.subset(["Repositories"]) }),
  model: Schema.Null,
  message: Message,
  queries: {
    hub: { query: LiveFleet, args: () => ({}) },
    session: { query: CurrentSession, args: () => ({}) },
    layout: { query: CurrentLayout, args: () => ({}) },
  },
}).make({
  init: () => null,
  update: {
    Searched: ($, { query }) =>
      $.run(
        Router.patchSearch(AppRoute, $.props.route, { q: query || undefined }).pipe(Command.asNoop),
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
      ),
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
  view: (h) => {
    const { hub, session, layout } = h.queries;
    const state = AsyncResult.isSuccess(hub) ? hub.value : null;
    const fleet = state?.snapshot?.fleet;

    if (!fleet) {
      return state?.status === "Reconnecting"
        ? EmptyState(h, "Can't reach the hub", [
            "The dashboard will reconnect as soon as the hub is running again.",
          ])
        : EmptyState(h, "Connecting to the hub…", ["Loading your fleet."]);
    }

    if (fleet.machines.length === 0) {
      const account = AsyncResult.isSuccess(session) ? session.value : null;

      const admin =
        account?._tag === "Open" || (account?._tag === "SignedIn" && account.user.role === "admin");

      return EmptyState(
        h,
        "No machines yet",
        admin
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
                    .children("Pair a machine"),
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

    const selection =
      search.repo === undefined
        ? null
        : { repository: search.repo, machine: search.machine ?? null };

    const props = {
      fleet,
      layout: layout.value,
      live: state.status === "Live",
      filter: search.filter ?? ("all" as const),
      query: search.q ?? "",
    };

    const page = selection === null ? h.div : h.div.onMount(EscapeSelection({}));

    return page
      .attr("data-fills-viewport", "")
      .class("flex min-h-0 flex-1 flex-col lg:flex-row")
      .children(
        h.div.class("flex min-h-0 min-w-0 flex-1 flex-col gap-3 px-4 pt-3 pb-4 sm:px-6").children(
          h.h1.class("sr-only").children("Repos"),
          RepositoryToolbar(h, {
            key: "toolbar",
            props,
            onEmit: { Searched: Message.Searched, Filtered: Message.Filtered },
          }),
          RepositoryGrid(h, {
            key: "grid",
            props: { ...props, selection },
            onEmit: { Selected: Message.Selected },
          }),
        ),
      );
  },
});
