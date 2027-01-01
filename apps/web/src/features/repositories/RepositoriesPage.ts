import { Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Mount, Router, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";

import { AppRoute } from "#/app/routes.ts";
import { repositoryQuery } from "#/rpc/fleetQuery.ts";
import { CurrentSession } from "#/rpc/SessionService.ts";
import { isAdmin } from "#/rpc/viewerRole.ts";
import { ClosePanel, closePanel } from "#/ui/closePanel.ts";
import { pageLoadingMark } from "#/ui/Loading.ts";
import { nextFrame } from "#/ui/nextFrame.ts";
import { escapeRegion, pageEscape } from "#/ui/pageEscape.ts";
import { SaveState } from "#/ui/SaveState.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";
import { watchOverflow } from "#/ui/watchOverflow.ts";
import { watchShown } from "#/ui/watchShown.ts";
import { supports } from "@fleetfrog/protocol/domain/agentFeature";
import { trashEntries } from "@fleetfrog/protocol/domain/trashEntries";

import { archivedCheckouts } from "../archive/archiveAvailability.ts";
import { viewCopy } from "../preferences/preferenceCopy.ts";
import { CurrentPreferences } from "../preferences/PreferencesService.ts";
import { SavePreference } from "../preferences/SavePreference.ts";
import { viewSaveNotice } from "../preferences/viewSaveNotice.ts";
import { findGridCell, findSummaryRow } from "./gridMessages.ts";
import { savedColumns, saveColumns, shownMachines } from "./machineColumns.ts";
import { CellTab } from "./panel/CellPanel.ts";
import { headingId } from "./panel/PanelHeader.ts";
import { RepositoryPanel, repositoryPanelId } from "./panel/RepositoryPanel.ts";
import { gridSelection, renamedRepositories, rowFor, rowLayout } from "./renamedRepositories.ts";
import { repositoryFleet } from "./repositoryFleet.ts";
import { RepositoryGrid } from "./RepositoryGrid.ts";
import { CurrentLayout } from "./RepositoryLayoutService.ts";
import { RepositorySelection } from "./RepositorySelection.ts";
import { RepositoryToolbar, summaryButtonId, ToolbarEvents } from "./RepositoryToolbar.ts";
import { repositoryViews } from "./repositoryViews.ts";
import { GridPreview } from "./ViewControls.ts";

import type { View } from "effect/ui";

import type { Machine } from "@fleetfrog/protocol/domain/fleet";

const summaryPreference = viewCopy("fleetfrog.gridSummary", Schema.NullOr(Schema.Boolean), null);

const rememberSummary = Command.make(
  "web/RememberGridSummary",
  { args: { open: Schema.Boolean } },
  ({ open }) =>
    Effect.sync(() => {
      summaryPreference.save(open);

      return Component.noop;
    }),
);

const pageHeading = Html.ref("Repos", "h1");

function EmptyState<M>(h: Html.H<M>, title: string, content: View.Children<M, never>) {
  return h.div
    .class("mx-auto max-w-md px-4 py-24 text-center")
    .children(
      h.h2.class("text-lg font-semibold").children(title),
      h.div.class("mt-2 text-sm text-ink-muted").children(content),
    );
}

const Message = UiSchema.TaggedEnum({
  ...ToolbarEvents,
  Saved: { state: SaveState },
  ResetFilters: { hidden: Schema.Boolean },
  Opened: {
    selection: RepositorySelection,
    summarySection: Schema.NullOr(Schema.String),
  },
  ChoseTab: { tab: CellTab },
  ChosePath: { path: Schema.String },
  Closed: {},
  LeftPanel: { selection: Schema.NullOr(RepositorySelection) },
  ChangedViewport: { narrow: Schema.Boolean },
  MeasuredSummary: { open: Schema.Boolean },
  MeasuredRows: { tall: Schema.Boolean },
});

export const EscapeSelection = pageEscape(
  "EscapeSelection",
  Message.Closed(),
  (page) => page.dataset.repositoryOpen !== "sidebar",
);

export class ScrollToCell extends Command.Service<ScrollToCell>()("web/ScrollToCell", {
  args: { selection: RepositorySelection },
}) {
  static readonly layer = this.toLayer(({ selection }) =>
    Effect.sync(() => {
      findGridCell(selection)?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }),
  );
}

export class FocusFullScreenPanel extends Command.Service<FocusFullScreenPanel>()(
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

export class RestoreFocus extends Command.Service<RestoreFocus>()("web/RestoreFocus", {
  args: {
    selection: Schema.NullOr(RepositorySelection),
    inSummary: Schema.Boolean,
    section: Schema.NullOr(Schema.String),
  },
}) {
  static readonly layer = this.toLayer(({ selection, inSummary, section }) =>
    Effect.map(nextFrame, () => {
      const active = document.activeElement;
      const heading = document.querySelector<HTMLElement>("[data-fills-viewport] h1");

      if (
        active === document.body ||
        active === heading ||
        active?.closest("#" + repositoryPanelId)
      ) {
        const target =
          (selection === null
            ? document.getElementById(summaryButtonId)
            : inSummary
              ? (findSummaryRow(selection, section) ?? document.getElementById(headingId))
              : findGridCell(selection)) ?? heading;

        target?.focus();
      }
    }),
  );
}

function selectedCell({ search }: Extract<AppRoute, { _tag: "RepositoryGrid" }>) {
  return search.repo === undefined
    ? null
    : { repository: search.repo, machine: search.machine ?? null };
}

function howToTurnOn(
  h: Html.H<typeof Message.Type>,
  machines: ReadonlyArray<Machine>,
  admin: boolean,
) {
  if (!machines.some((machine) => supports(machine, "repositories"))) {
    return ["The agents on your machines don't report repositories."];
  }

  if (!admin) {
    return ["Ask an admin to turn them on in a machine's settings."];
  }

  return [
    "Choose a machine in ",
    h.a
      .attr("href", AppRoute.Fleet.href())
      .class("text-accent-text underline-offset-2 hover:underline")
      .children("Fleet"),
    " and turn on Repositories in its settings.",
  ];
}

export const RepositoriesPage = Html.component({
  name: "RepositoriesPage",
  props: Schema.Struct({ route: AppRoute.subset(["RepositoryGrid"]) }),
  model: Schema.Struct({
    preview: Schema.NullOr(GridPreview),
    narrow: Schema.Boolean,
    summaryOpen: Schema.NullOr(Schema.Boolean),
    tallRows: Schema.Boolean,
    summarySection: Schema.NullOr(Schema.String),
  }),
  message: Message,
  reads: { toasts: { provider: ToastProvider, optional: true } },
  queries: {
    preferences: { query: CurrentPreferences, args: () => ({}) },
    hub: repositoryQuery,
    session: { query: CurrentSession, args: () => ({}) },
    layout: { query: CurrentLayout, args: () => ({}) },
  },
})
  .make({
    init: () => ({
      preview: null,
      narrow: false,
      summarySection: null,
      summaryOpen: summaryPreference.load(),
      tallRows: false,
    }),
    onPropsChange: ({ route }, previous) => {
      const { search } = route;
      const { repo, summary } = previous.route.search;

      return search.repo === undefined && (repo !== undefined || (summary && !search.summary))
        ? Message.LeftPanel({ selection: selectedCell(previous.route) })
        : undefined;
    },
    update: {
      ChangedViewport: ($, { narrow }) => {
        const next = $.evolve({ narrow });

        const { repo, summary } = $.props.route.search;

        return narrow && (repo !== undefined || summary)
          ? next.run(FocusFullScreenPanel.make().pipe(Command.asNoop))
          : next;
      },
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
      Previewed: ($, { preview }) => $.evolve({ preview }),
      Applied: ($, { sessions, columns }) => {
        const { preferences } = $.queries;

        return $.evolve({ preview: null }).run(
          ...saveColumns(preferences, columns, (state) => Message.Saved({ state })),
          ...(sessions === Boolean($.props.route.search.sessions)
            ? []
            : [
                Router.patchSearch(AppRoute, $.props.route, {
                  sessions: sessions || undefined,
                }).pipe(Command.asNoop),
              ]),
        );
      },
      Saved: ($, { state }) => $.send(ToastProvider, viewSaveNotice("grid", state)),
      ResetFilters: ($, { hidden }) =>
        $.run(
          Router.patchSearch(AppRoute, $.props.route, {
            q: undefined,
            filter: hidden ? "hidden" : undefined,
          }).pipe(Command.asNoop),
          HtmlCommand.focus(pageHeading, () => Component.noop),
        ),
      Opened: ($, { selection, summarySection }) =>
        $.evolve({ summarySection })
          .run(
            Router.patchSearch(
              AppRoute,
              $.props.route,
              {
                repo: selection.repository,
                machine: selection.machine ?? undefined,
                path: selection.path,
              },
              { history: $.props.route.search.repo === undefined ? "push" : "replace" },
            ).pipe(Command.asNoop),
          )
          .run(ScrollToCell.make({ selection }).pipe(Command.asNoop)),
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
      LeftPanel: ($, { selection }) => {
        const { narrow, summarySection: section } = $.model;
        const inSummary = narrow ? $.props.route.search.summary === true : section !== null;

        return $.run(RestoreFocus.make({ selection, inSummary, section }).pipe(Command.asNoop));
      },
      MeasuredRows: ($, { tall }) => $.evolve({ tallRows: tall }),
      MeasuredSummary: ($, { open }) => $.evolve({ summaryOpen: open }),
      ToggledSummary: ($) => {
        if (!$.model.narrow) {
          const open = !$.model.summaryOpen;

          return $.evolve({ summaryOpen: open }).run(rememberSummary.make({ open }));
        }

        return $.run(
          Router.patchSearch(AppRoute, $.props.route, { summary: true }, { history: "push" }).pipe(
            Command.asNoop,
          ),
        );
      },
      Closed: ($) => {
        const { filter, q, repo, summary, sessions } = $.props.route.search;

        return $.run(
          closePanel(
            AppRoute.RepositoryGrid({
              search: {
                ...(filter && { filter }),
                ...(sessions && { sessions }),
                ...(q !== undefined && { q }),
                ...(repo !== undefined && summary && { summary }),
              },
            }),
          ),
        );
      },
    },
    view: (h, { narrow, preview, summaryOpen, tallRows }) => {
      const { hub, session, layout } = h.queries;
      const state = AsyncResult.isSuccess(hub) ? hub.value : null;

      const { search } = h.props.route;
      const selected = selectedCell(h.props.route);
      const summary = narrow && selected === null && search.summary === true;

      const heading = h.h1
        .ref(pageHeading)
        .attrs({ tabindex: "-1", autofocus: selected === null && !summary ? "" : undefined })
        .class("sr-only")
        .children("Repos");

      if (!state?.snapshot) {
        return h.div(h.div(heading, waitingForHub(h, hub, "page", "Repositories")));
      }

      const { receivedAt } = state.snapshot;
      const raw = repositoryFleet(state.snapshot.fleet);

      if (state.snapshot.fleet.machines.length === 0) {
        return h.div(
          h.div
            .class("px-4 pt-1 sm:px-6")
            .children(
              heading,
              repositoryViews(h, "grid", { admin: isAdmin(session) }),
              EmptyState(
                h,
                "No machines yet",
                isAdmin(session)
                  ? [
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
                  : ["Ask an admin to add a machine to Fleet."],
              ),
            ),
        );
      }

      if (raw.machines.length === 0) {
        return h.div(
          h.div
            .class("px-4 pt-1 sm:px-6")
            .children(
              heading,
              repositoryViews(h, "grid", { admin: isAdmin(session) }),
              EmptyState(
                h,
                "No machine has repositories turned on",
                howToTurnOn(h, state.snapshot.fleet.machines, isAdmin(session)),
              ),
            ),
        );
      }

      if (!AsyncResult.isSuccess(layout)) {
        return h.div(h.div(heading, pageLoadingMark(h, "Hub")));
      }

      const owner =
        AsyncResult.isSuccess(session) && session.value._tag === "SignedIn"
          ? session.value.user.id
          : null;

      const columns = savedColumns(h.queries.preferences);

      const fleet = renamedRepositories(raw, layout.value);
      const displayed = rowLayout(layout.value, fleet.repositories);
      const row = selected && rowFor(fleet, selected.repository);
      const selection = selected && row ? { ...selected, repository: row.key } : selected;

      const props = {
        fleet,
        layout: displayed,
        live: state.status === "Live",
        filter: search.filter ?? ("all" as const),
        query: search.q ?? "",
      };

      const machinePage =
        selection !== null &&
        selection.machine !== null &&
        fleet.machines.some(({ id }) => id === selection.machine) &&
        fleet.repositories.some(({ key }) => key === selection.repository);

      const machineCount = shownMachines(fleet.machines, preview?.columns ?? columns).length;
      const sessions = owner && (preview?.sessions ?? search.sessions);

      const fullWidth = 15 + 13 * machineCount;
      const gridWidth = sessions || machineCount === 1 ? fullWidth : 16.5 + 3.5 * machineCount;

      const measure = (
        name: string,
        width: number,
        measured: (overflow: boolean) => typeof Message.Type,
      ) =>
        h.div
          .attr("data-grid-fit", name)
          .class(
            "pointer-events-none invisible absolute inset-x-0 h-0 overflow-hidden lg:overflow-y-scroll",
          )
          .onMount(watchOverflow().pipe(Mount.map(measured)))
          .children(h.div.attr("data-measure", "").style({ width: `calc(${width + 3}rem + 2px)` }));

      const panelMode = narrow ? "fullscreen" : "sidebar";

      const page =
        selection === null && !summary
          ? h.div
          : h.div
              .attr("data-repository-open", machinePage ? "page" : panelMode)
              .attr(escapeRegion, "")
              .onMount(EscapeSelection({}));

      return page
        .attr("data-fills-viewport", "")
        .style({ "--grid-width": String(gridWidth) + "rem" })
        .class(
          "relative min-h-0 flex-1",
          machinePage
            ? "flex flex-col"
            : "grid grid-cols-[minmax(0,1fr)_auto] grid-rows-[auto_minmax(0,1fr)]",
          summaryOpen === null && !selection && "lg:opacity-0",
          tallRows && "lg:[--compact-row:3.375rem]",
        )
        .children(
          measure("summary", gridWidth + 30, (overflow) =>
            Message.MeasuredSummary({ open: summaryPreference.load() ?? !overflow }),
          ),
          measure("rows", fullWidth, (overflow) => Message.MeasuredRows({ tall: !overflow })),
          h.span
            .class("absolute size-px lg:hidden")
            .attr("aria-hidden", "true")
            .onMount(
              watchShown({ mark: "narrow" }).pipe(
                Mount.map((shown) => Message.ChangedViewport({ narrow: shown })),
              ),
            ),
          !machinePage &&
            h.div.class("col-span-full min-w-0 space-y-3 px-4 pt-1 pb-3 sm:px-6").children(
              heading,
              repositoryViews(h, "grid", { admin: isAdmin(session) }),
              RepositoryToolbar(h, {
                key: "toolbar",
                props: {
                  ...props,
                  columns,
                  ...(owner && { sessions: Boolean(search.sessions) }),
                  archived: isAdmin(session)
                    ? archivedCheckouts(fleet).length + (fleet.sharedArchiveCount ?? 0)
                    : 0,
                  trashed: isAdmin(session) ? trashEntries(state.snapshot.fleet).length : 0,
                  ...(!narrow && !selection && { summaryOpen: summaryOpen !== false }),
                  covered: narrow && (selection !== null || summary),
                },
                onEmit: {
                  Previewed: Message.Previewed,
                  Applied: Message.Applied,
                  Searched: Message.Searched,
                  Filtered: Message.Filtered,
                  ToggledSummary: () => Message.ToggledSummary(),
                },
              }),
            ),
          !machinePage &&
            h.div.class("flex min-h-0 min-w-0 flex-col px-4 pb-4 sm:px-6").children(
              RepositoryGrid(h, {
                key: "grid",
                props: {
                  ...props,
                  columns: preview?.columns ?? columns,
                  layout: preview
                    ? {
                        ...displayed,
                        sort: preview.sort,
                        groupByOwner: preview.groupByOwner,
                        groups: preview.groups ?? displayed.groups,
                      }
                    : displayed,
                  selection,
                  admin: isAdmin(session),
                  ...(sessions && { sessionOwner: owner }),
                },
                onEmit: {
                  Selected: (event) =>
                    Message.Opened({
                      selection: gridSelection(fleet, event.selection),
                      summarySection: null,
                    }),
                  ResetFilters: Message.ResetFilters,
                },
              }),
            ),
          (selection || summary || (!narrow && summaryOpen !== false)) &&
            RepositoryPanel(h, {
              key: "panel",
              props: {
                fleet,
                hidden: layout.value.hidden ?? [],
                receivedAt,
                selection: selected,
                path: search.path ?? null,
                tab: search.tab ?? "working-trees",
                summary,
              },
              onEmit: {
                Selected: ({ repository, machine, summarySection = null }) =>
                  Message.Opened({
                    selection: { repository, machine },
                    summarySection,
                  }),
                ChoseTab: Message.ChoseTab,
                ChosePath: Message.ChosePath,
                Closed: () => Message.Closed(),
              },
            }),
        );
    },
  })
  .pipe(
    Component.provide(SavePreference.layer),
    Component.provide(ScrollToCell.layer),
    Component.provide(FocusFullScreenPanel.layer),
    Component.provide(RestoreFocus.layer),
    Component.provide(ClosePanel.layer),
  );
