import { Equal, Redacted, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";

import { AppRoute } from "#/app/routes.ts";
import { MachineIcons } from "#/rpc/Hub.ts";
import { isNextRefused, keepLoadedPages, loadedValue } from "#/rpc/keepLoaded.ts";
import { Button } from "#/ui/Button.ts";
import { clearsAppHeader } from "#/ui/clearsAppHeader.ts";
import { pageLoadingMark, paneLoadingMark, PanelLoading } from "#/ui/Loading.ts";
import { plural } from "#/ui/plural.ts";
import { RefreshNotice } from "#/ui/RefreshNotice.ts";
import { SaveState } from "#/ui/SaveState.ts";
import { Switch } from "#/ui/TextField.ts";
import { Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { Count } from "@fleetfrog/protocol/domain/count";
import {
  maxSearchLength,
  minSearchLength,
  ProjectId,
  SessionId,
} from "@fleetfrog/protocol/domain/history";
import {
  defaultSessionsView,
  SessionsView,
  type SessionColumn,
} from "@fleetfrog/protocol/domain/preferences";

import { emptyPanel, facetChips, searchingStatus, showMore } from "../overview/overviewFeedback.ts";
import { menuChoice, menuRow, ViewMenu } from "../overview/overviewMenus.ts";
import { ChosenGroup } from "../overview/overviewSections.ts";
import { OverviewToolbar } from "../overview/OverviewToolbar.ts";
import { CurrentPreferences } from "../preferences/PreferencesService.ts";
import { SavePreference } from "../preferences/SavePreference.ts";
import { viewSaveNotice } from "../preferences/viewSaveNotice.ts";
import { LiveProjects } from "../projects/projectCommands.ts";
import { sessionDaySection } from "./sessionDaySection.ts";
import { describeFailure, failureOf } from "./sessionFailure.ts";
import {
  activeFacets,
  editedFilter,
  FacetPatch,
  noFacets,
  noPath,
  sessionFilterMenu,
  SessionsPatch,
  TypedPath,
} from "./sessionFilterMenu.ts";
import {
  countArgs,
  listArgs,
  loadedPlaces,
  noPlaces,
  noText,
  savedView,
  settled,
  typedArgs,
  inProject,
} from "./sessionList.ts";
import {
  CountSessions,
  isSearchable,
  ListSessions,
  refreshSessions,
  SearchText,
  Today,
  TypedText,
} from "./sessionQueries.ts";
import { sessionTableColumns } from "./sessionRow.ts";
import { arrangeRows, HeldRows, holdRows, narrowSections } from "./sessionRows.ts";
import { describeCounts, describeSearched, sessionFilter, shownGroup } from "./sessionsView.ts";
import { OpenedSessions, toggleOpened } from "./SessionTree.ts";

export const SessionsRoute = AppRoute.subset(["Sessions"]);
export type SessionsRoute = typeof SessionsRoute.Type;

const OpenMenu = Schema.Literals(["filter", "view"]);

const Events = UiSchema.TaggedEnum({
  Searched: { text: SearchText },
  Narrowed: { search: SessionsPatch },
  Held: { held: Schema.NullOr(HeldRows) },
});

const Message = UiSchema.TaggedEnum({
  ChoseGroup: { selection: Schema.NullOr(ChosenGroup) },
  Searched: { text: SearchText },
  RequestedSearch: {},
  ClearedSearch: {},
  Filtered: { patch: FacetPatch },
  RemovedFilter: { patch: FacetPatch },
  FoundProject: { find: Schema.String },
  TypedFile: { path: Schema.String },
  EnteredFile: { path: Schema.String },
  ShowedAll: {},
  ToggledMenu: { menu: OpenMenu, open: Schema.Boolean },
  ChangedView: { view: SessionsView },
  FinishedSave: { state: SaveState },
  Folded: { folded: Schema.Boolean },
  ToggledSession: { session: SessionId },
  RequestedMore: {},
  Read: { refused: Schema.Boolean },
  Refined: {},
  RequestedLatest: {},
  Returned: {},
  Retried: {},
});
type Message = typeof Message.Type;

const searchRef = Html.ref("Session search", "input");
const focusSearch = HtmlCommand.focus(searchRef, () => Component.noop);
const filterButton = Html.ref("Session filter", "button");
const firstDay = Html.ref("First day of sessions", "h2");

const nestLabel = "Nest sessions agents started";

const orders = [
  { value: "active", label: "Last active" },
  { value: "started", label: "Started" },
] as const;

const narrowTo = (search: typeof SessionsPatch.Type) => Events.Narrowed({ search });

function listing({
  props,
  queries,
}: {
  readonly props: Parameters<typeof settled>[0];
  readonly queries: Parameters<typeof listArgs>[1] & {
    readonly typed: Parameters<typeof settled>[1];
  };
}) {
  return listArgs(settled(props, queries.typed), queries);
}

const holding = (
  held: typeof HeldRows.Type | null,
  overview: Parameters<typeof listing>[0] & {
    readonly queries: { readonly sessions: Parameters<typeof holdRows>[2] };
  },
) => holdRows(held, listing(overview), overview.queries.sessions);

export const SessionsOverview = Html.component({
  name: "SessionsOverview",
  props: Schema.Struct({
    owner: Schema.String,
    route: SessionsRoute,
    shown: Schema.Boolean,
    text: SearchText,
    purges: Schema.NullOr(Count),
    project: Schema.NullOr(ProjectId),
  }),
  model: Schema.Struct({
    menu: Schema.NullOr(OpenMenu),
    folded: Schema.Boolean,
    opened: OpenedSessions,
    find: Schema.String,
    path: TypedPath,
    refused: Schema.Boolean,
    refined: Schema.Boolean,
    held: Schema.NullOr(HeldRows),
  }),
  message: Message,
  events: Events,
  reads: { toasts: { provider: ToastProvider, optional: true } },
  queries: {
    projects: { query: LiveProjects, args: ({ props }) => ({ owner: props.owner }) },
    icons: { query: MachineIcons, args: () => ({}) },
    day: { query: Today, args: () => ({}) },
    preferences: { query: CurrentPreferences, args: () => ({}) },
    typed: { query: TypedText, debounce: "250 millis", args: ({ props }) => typedArgs(props) },
    counts: {
      query: CountSessions,
      args: ({ props, queries }) => countArgs(settled(props, queries.typed), queries),
    },
    sessions: {
      query: ListSessions,
      args: listing,
      onChange: (result) =>
        AsyncResult.isSuccess(result) && !result.waiting
          ? Message.Read({ refused: isNextRefused(result.value) })
          : undefined,
    },
  },
})
  .make({
    init: () => ({
      menu: null,
      folded: false,
      opened: [],
      find: "",
      path: noPath,
      refused: false,
      refined: false,
      held: null,
    }),
    onPropsChange: ({ shown, route, text }, previous) =>
      shown && previous.shown && !Equal.equals([route, text], [previous.route, previous.text])
        ? Message.Refined()
        : undefined,
    update: {
      ChoseGroup: ($, { selection }) => $.emit(narrowTo({ group: selection ?? undefined })),
      Searched: ($, { text }) => $.emit(Events.Searched({ text })),
      RequestedSearch: ($) =>
        $.run(focusSearch).run(HtmlCommand.select(searchRef, () => Component.noop)),
      ClearedSearch: ($) => $.emit(Events.Searched({ text: noText })).run(focusSearch),
      Filtered: ($, { patch }) => $.evolve({ path: noPath }).emit(narrowTo(patch)),
      RemovedFilter: ($, { patch }) =>
        $.emit(narrowTo(patch)).run(HtmlCommand.focus(filterButton, () => Component.noop)),
      FoundProject: ($, { find }) => $.evolve({ find }),
      TypedFile: ($, { path }) => $.evolve({ path: { typed: path, refused: false } }),
      EnteredFile: ($, { path }) => {
        const patch = editedFilter(path);

        return patch === null
          ? $.evolve({ path: { typed: path, refused: true } })
          : $.evolve({ path: noPath }).emit(narrowTo(patch));
      },
      ShowedAll: ($) =>
        $.emit(Events.Searched({ text: noText }))
          .emit(narrowTo({ group: undefined, ...noFacets }))
          .run(focusSearch),
      ToggledMenu: ($, { menu, open }) =>
        $.evolve({
          menu: (current) => (open ? menu : current === menu ? null : current),
          find: "",
          path: noPath,
        }),
      ChangedView: ($, { view }) =>
        $.run(
          Command.map(SavePreference.make({ patch: { sessions: view } }), (state) =>
            Message.FinishedSave({ state }),
          ),
        ),
      FinishedSave: ($, { state }) => $.send(ToastProvider, viewSaveNotice("sessions", state)),
      Folded: ($, { folded }) => $.evolve({ folded }),
      ToggledSession: ($, { session }) =>
        $.evolve({ opened: (opened) => toggleOpened(opened, session) }),
      RequestedMore: ($) => $.loadMore("sessions"),
      Read: ($, { refused }) => {
        const held = holding($.model.held, $);

        return $.evolve({ refused, held }).emit(Events.Held({ held }));
      },
      Refined: ($) => $.evolve({ refined: true }),
      RequestedLatest: ($) => {
        const held = holding(null, $);

        return $.evolve({ held })
          .emit(Events.Held({ held }))
          .run(HtmlCommand.focus(firstDay, () => Component.noop));
      },
      Returned: ($) => {
        if (!$.props.shown) {
          return $.model;
        }

        const held = holding(null, $);

        return $.evolve({ held }).emit(Events.Held({ held }));
      },
      Retried: ($) => $.run(refreshSessions.make({})),
    },
    subscriptions: ({ props }) => [
      props.shown &&
        props.project === null &&
        HtmlSubscription.shortcuts([{ key: "/", message: Message.RequestedSearch() }]),
      HtmlSubscription.onVisibility((visible) => (visible ? Message.Returned() : undefined)),
    ],
    view: (h, { menu, folded, opened, find, path, refused, refined, held }) => {
      const { owner, purges, route, text, project } = h.props;
      const { projects, preferences } = h.queries;
      const sessions = keepLoadedPages(h.queries.sessions, ({ before }) => before !== null);
      const { search } = route;
      const day = AsyncResult.isSuccess(h.queries.day) ? h.queries.day.value : null;
      const places = loadedPlaces(projects);
      const group = shownGroup(search, places ?? noPlaces);
      const view = savedView(preferences);
      const offers = (column: SessionColumn) => project === null || column !== "project";

      const shownView =
        project === null
          ? view
          : { ...view, hiddenColumns: [...view.hiddenColumns, "project" as const] };

      const typed = Redacted.value(text).trim();
      const searchable = isSearchable(text);
      const tooShort = typed !== "" && !searchable;

      const page = h.div.class(
        project === null
          ? "mx-auto w-full max-w-repositories flex-1 space-y-4 px-4 pt-4 pb-16 sm:px-8"
          : "space-y-4",
        clearsAppHeader,
      );

      const failure = refused ? new Denied() : failureOf(projects, sessions);

      if (failure?._tag === "Denied") {
        return page.children(
          h.div
            .class(emptyPanel)
            .children(
              h.p
                .attr("role", "alert")
                .class("max-w-lg text-ink")
                .children(describeFailure(failure, "load sessions")),
              Button(h, { onPress: Message.Retried() }).children("Try again"),
            ),
        );
      }

      const counted = describeCounts(
        loadedValue(h.queries.counts),
        search,
        places ?? noPlaces,
        project,
      );

      const facets = activeFacets(search, places ?? noPlaces);
      const narrowed = searchable || facets.length > 0;

      const filter =
        day !== null && places !== null
          ? sessionFilter(inProject(search, project), places, day)
          : null;

      const nothing = day !== null && places !== null && filter === null;

      const list = AsyncResult.isSuccess(sessions) && !nothing ? sessions.value : null;
      const searching = searchable && (h.queries.typed.waiting || sessions.waiting);

      const requested = listing(h);

      const answersEarlierRequest =
        (searchable && h.queries.typed.waiting) ||
        (requested !== undefined && !Equal.equals(list?.pages[0]?.listing, requested));

      const searchedTo = list?.pages.at(-1)?.searchedTo;

      const paused =
        searchedTo === undefined || day === null ? null : describeSearched(searchedTo, day.zone);

      const toggleMenu = (name: typeof OpenMenu.Type) => (open: boolean) =>
        Message.ToggledMenu({ menu: name, open });

      const isCounted = !searching && !(searchable && h.queries.counts.waiting);

      const found = counted.found === null || !isCounted ? null : plural(counted.found, "session");

      const status = tooShort ? `Type at least ${minSearchLength} characters to search.` : found;

      const outcome = [found === null ? null : `${found} found`, paused]
        .filter((part) => part !== null)
        .join(". ");

      const unmatched =
        paused === null ? `No sessions match "${typed}".` : `No matches for "${typed}" yet.`;

      const { sections: loaded, outdated } =
        list === null || day === null
          ? { sections: [], outdated: false }
          : arrangeRows(held, list, held?.listing.order ?? view.order, day);

      const sections =
        answersEarlierRequest && requested !== undefined
          ? narrowSections(loaded, requested.filter)
          : loaded;

      const emptied = answersEarlierRequest && sections.length === 0;
      const awaitsRows = list === null || (emptied && !searchable);
      const more = list === null || emptied ? { _tag: "End" as const } : list.more;

      return page.children(
        OverviewToolbar(h, {
          groups: {
            choices: counted.groups,
            saved: true,
            shown: project === null,
            selection: group,
            folded,
            onFold: (value) => Message.Folded({ folded: value }),
            onChoose: (selection) => Message.ChoseGroup({ selection }),
          },
          find: {
            shortcut: project === null,
            inputRef: searchRef,
            label: "Search sessions",
            value: Redacted.value(text),
            maxLength: maxSearchLength,
            onSearch: (value) => Message.Searched({ text: Redacted.make(value) }),
            onClear: Message.ClearedSearch(),
            filterMenu: sessionFilterMenu(h, {
              search,
              counts: counted,
              find,
              path,
              triggerRef: filterButton,
              open: menu === "filter",
              onOpenChange: toggleMenu("filter"),
              onFind: (value) => Message.FoundProject({ find: value }),
              onTypePath: (value) => Message.TypedFile({ path: value }),
              onEnterPath: (value) => Message.EnteredFile({ path: value }),
              onChange: (patch) => Message.Filtered({ patch }),
            }),
          },
          viewMenu: ViewMenu(h, {
            view,
            defaultView: defaultSessionsView,
            columns: sessionTableColumns.filter(({ column }) => offers(column)),
            order: [
              menuChoice(h, {
                legend: "Order",
                choices: orders,
                value: view.order,
                onChange: (order) => Message.ChangedView({ view: { ...view, order } }),
              }),
            ],
            grouping: [
              !searchable &&
                h.div.class(menuRow).children(
                  h.span.attr("aria-hidden", "true").children(nestLabel),
                  Switch(h, {
                    label: nestLabel,
                    checked: view.nested,
                    onToggle: (nested) => Message.ChangedView({ view: { ...view, nested } }),
                  }),
                ),
            ],
            open: menu === "view",
            onOpenChange: toggleMenu("view"),
            onChange: (next) => Message.ChangedView({ view: next }),
          }),
        }),
        h.p
          .attr("role", "status")
          .class("sr-only")
          .children(tooShort ? status : searching ? searchingStatus(h) : narrowed && outcome),
        (narrowed || tooShort) &&
          facetChips(h, {
            facets,
            searching,
            status,
            onRemove: (patch) => Message.RemovedFilter({ patch }),
          }),
        RefreshNotice(h, {
          subject: "the session list",
          results: [h.queries.sessions, h.queries.counts],
          onRetry: Message.Retried(),
        }),
        failure !== undefined &&
          h.div
            .key("failure")
            .class(emptyPanel)
            .children(
              h.p.attr("role", "alert").children(describeFailure(failure, "load sessions")),
              Button(h, { onPress: Message.Retried() }).children("Try again"),
            ),
        failure === undefined &&
          awaitsRows &&
          (list === null || sessions.waiting) &&
          !nothing &&
          (refined
            ? !searching && PanelLoading(h, "Loading sessions…")
            : project === null
              ? pageLoadingMark(h)
              : paneLoadingMark(h)),
        list !== null &&
          day !== null &&
          filter !== null &&
          purges !== null &&
          h.div
            .key("sessions")
            .attr("aria-busy", answersEarlierRequest ? "true" : undefined)
            .class("@container/list space-y-5 transition-opacity aria-busy:opacity-50")
            .children(
              sections.map((section, index) =>
                sessionDaySection(h, section, {
                  day,
                  heading: project === null ? "h2" : "h3",
                  complete: index < sections.length - 1 || more._tag === "End",
                  ...(index === 0 && { headingRef: firstDay }),
                  ...(index === 0 && outdated && { onShowLatest: Message.RequestedLatest() }),
                  branch: {
                    owner,
                    purges,
                    filter,
                    places: places ?? noPlaces,
                    icons: loadedValue(h.queries.icons) ?? [],
                    text,
                    view: shownView,
                    opened,
                    project,
                    onToggle: (session) => Message.ToggledSession({ session }),
                  },
                }),
              ),
            ),
        (nothing || (!awaitsRows && list.items.length === 0)) &&
          (narrowed || group !== null
            ? h.div
                .key("none")
                .class(emptyPanel)
                .children(
                  h.p.attr("dir", "auto").children(searchable ? unmatched : "No sessions match."),
                  paused === null &&
                    Button(h, { onPress: Message.ShowedAll() }).children("Show all sessions"),
                )
            : h.div
                .key("empty")
                .class(emptyPanel)
                .children(
                  h[project === null ? "h2" : "h3"]
                    .class("text-lg font-semibold text-ink")
                    .children("No sessions yet"),
                  h.p
                    .class("max-w-md")
                    .children(
                      project === null
                        ? "Sessions from the machines you add appear here. Admins can add machines in Fleet, and choose what each one collects in Settings › Sessions."
                        : "Start one in a linked repo or folder.",
                    ),
                )),
        showMore(h, {
          more,
          label: paused === null ? "Show more sessions" : "Search older sessions",
          note: paused,
          describe: (error) => describeFailure(error, "load more sessions"),
          onPress: Message.RequestedMore(),
        }),
      );
    },
  })
  .pipe(
    Component.provide([
      SavePreference.layer,
      LiveProjects.layer,
      Today.layer,
      TypedText.layer,
      ListSessions.layer,
      CountSessions.layer,
    ]),
  );
