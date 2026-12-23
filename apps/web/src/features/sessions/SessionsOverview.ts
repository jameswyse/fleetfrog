import { Redacted, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";
import { CalendarDays, X } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { isNextRefused, keepLoadedPages, loadedValue } from "#/rpc/keepLoaded.ts";
import { Button, Spinner } from "#/ui/Button.ts";
import { Icon } from "#/ui/Icon.ts";
import { plural } from "#/ui/plural.ts";
import { RefreshNotice } from "#/ui/RefreshNotice.ts";
import { Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { Count } from "@fleetfrog/protocol/domain/count";
import { minSearchLength, SessionId } from "@fleetfrog/protocol/domain/history";
import {
  defaultSessionsView,
  SessionsView,
  type Preferences,
} from "@fleetfrog/protocol/domain/preferences";

import { ViewMenu } from "../overview/overviewMenus.ts";
import { ChosenGroup } from "../overview/overviewSections.ts";
import { overviewCell, overviewGrids } from "../overview/OverviewTable.ts";
import { OverviewToolbar } from "../overview/OverviewToolbar.ts";
import { CurrentPreferences } from "../preferences/PreferencesService.ts";
import { SavePreference } from "../preferences/SavePreference.ts";
import { LiveProjects } from "../projects/projectCommands.ts";
import { SaveState } from "../settings/SaveState.ts";
import { dayName } from "./sessionDates.ts";
import { describeFailure, failureOf } from "./sessionFailure.ts";
import { activeFacets, noFacets, sessionFilterMenu, FacetPatch } from "./sessionFilterMenu.ts";
import {
  countArgs,
  listArgs,
  loadedPlaces,
  noPlaces,
  noText,
  settled,
  typedArgs,
} from "./sessionList.ts";
import {
  CountSessions,
  isSearchable,
  ListSessions,
  refreshSessions,
  SearchText,
  Today,
  TypedText,
  type Day,
} from "./sessionQueries.ts";
import { sessionColumnWidths, sessionNameWidth, sessionTableColumns } from "./sessionRow.ts";
import { describeCounts, sessionDays, sessionFilter, shownGroup } from "./sessionsView.ts";
import { OpenedSessions, sessionBranch, toggleOpened } from "./SessionTree.ts";

import type { ListedSession } from "@fleetfrog/protocol/domain/history";

export const SessionsRoute = AppRoute.subset(["Sessions"]);
export type SessionsRoute = typeof SessionsRoute.Type;

const OpenMenu = Schema.Literals(["filter", "view"]);

const Events = UiSchema.TaggedEnum({ Searched: { text: SearchText } });

const Message = UiSchema.TaggedEnum({
  ChoseGroup: { selection: Schema.NullOr(ChosenGroup) },
  Searched: { text: SearchText },
  RequestedSearch: {},
  ClearedSearch: {},
  Filtered: { patch: FacetPatch },
  RemovedFilter: { patch: FacetPatch },
  FoundProject: { find: Schema.String },
  ShowedAll: {},
  ToggledMenu: { menu: OpenMenu, open: Schema.Boolean },
  ChangedView: { view: SessionsView },
  FinishedSave: { state: SaveState },
  Folded: { folded: Schema.Boolean },
  ToggledSession: { session: SessionId },
  RequestedMore: {},
  Read: { refused: Schema.Boolean },
  Retried: {},
});
type Message = typeof Message.Type;

const searchRef = Html.ref("Session search", "input");
const focusSearch = HtmlCommand.focus(searchRef, () => Component.noop);
const filterButton = Html.ref("Session filter", "button");

function narrow(route: SessionsRoute, search: Router.SearchPatch<SessionsRoute>) {
  return Router.patchSearch(AppRoute, route, search).pipe(Command.asNoop);
}

function savedView(preferences: AsyncResult.AsyncResult<Preferences, unknown>) {
  return AsyncResult.isSuccess(preferences) ? preferences.value.sessions : defaultSessionsView;
}

function daySection(
  h: Html.H<Message>,
  { date, items }: { readonly date: string | null; readonly items: ReadonlyArray<ListedSession> },
  options: {
    readonly day: Day;
    readonly complete: boolean;
    readonly branch: Omit<Parameters<typeof sessionBranch<Message>>[2], "depth" | "date" | "zone">;
  },
) {
  const { day, complete, branch } = options;
  const id = "sessions-" + (date ?? "undated");

  return h.section
    .key(id)
    .attr("aria-labelledby", id)
    .class("space-y-1.5")
    .children(
      h.div.class(overviewGrids.wideName + " items-center border-x border-transparent").children(
        h.div
          .class(overviewCell + sessionNameWidth + "col-span-6 flex min-h-9 items-center gap-2.5")
          .children(
            Icon(h, CalendarDays, "size-4.5 text-ink-muted"),
            h.h2
              .attr("id", id)
              .class("flex min-w-0 items-baseline gap-2 text-base font-semibold")
              .children(
                date === null ? "Start time unknown" : dayName(date, day.today),
                complete &&
                  h.span
                    .class("text-sm font-normal text-ink-muted tabular-nums")
                    .children(String(items.length)),
              ),
          ),
        sessionTableColumns
          .filter(({ column }) => !branch.view.hiddenColumns.includes(column))
          .map(({ column, label }) =>
            h.span
              .key(column)
              .attr("aria-hidden", "true")
              .class(
                sessionColumnWidths[column] +
                  "hidden text-[0.8125rem] font-medium whitespace-nowrap text-ink-muted @machines:block",
              )
              .children(label),
          ),
      ),
      h.ul
        .class("overflow-hidden rounded-xl border border-line bg-surface")
        .children(
          items.map((item) =>
            sessionBranch(h, item, { ...branch, depth: 0, date, zone: day.zone }),
          ),
        ),
    );
}

const emptyPanel =
  "flex flex-col items-center gap-3 rounded-xl border border-line bg-surface px-4 py-12 text-center text-sm text-ink-muted";

export const SessionsOverview = Html.component({
  name: "SessionsOverview",
  props: Schema.Struct({
    owner: Schema.String,
    route: SessionsRoute,
    shown: Schema.Boolean,
    text: SearchText,
    purges: Schema.NullOr(Count),
  }),
  model: Schema.Struct({
    menu: Schema.NullOr(OpenMenu),
    folded: Schema.Boolean,
    opened: OpenedSessions,
    saved: SaveState,
    find: Schema.String,
    refused: Schema.Boolean,
  }),
  message: Message,
  events: Events,
  queries: {
    projects: { query: LiveProjects, args: ({ props }) => ({ owner: props.owner }) },
    day: { query: Today, args: () => ({}) },
    preferences: { query: CurrentPreferences, args: () => ({}) },
    typed: { query: TypedText, debounce: "250 millis", args: ({ props }) => typedArgs(props) },
    counts: {
      query: CountSessions,
      args: ({ props, queries }) => countArgs(settled(props, queries.typed), queries.day),
    },
    sessions: {
      query: ListSessions,
      args: ({ props, queries }) => listArgs(settled(props, queries.typed), queries),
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
      saved: SaveState.Idle(),
      find: "",
      refused: false,
    }),
    update: {
      ChoseGroup: ($, { selection }) =>
        $.run(narrow($.props.route, { group: selection ?? undefined })),
      Searched: ($, { text }) => $.emit(Events.Searched({ text })),
      RequestedSearch: ($) =>
        $.run(focusSearch).run(HtmlCommand.select(searchRef, () => Component.noop)),
      ClearedSearch: ($) => $.emit(Events.Searched({ text: noText })).run(focusSearch),
      Filtered: ($, { patch }) => $.run(narrow($.props.route, patch)),
      RemovedFilter: ($, { patch }) =>
        $.run(narrow($.props.route, patch)).run(
          HtmlCommand.focus(filterButton, () => Component.noop),
        ),
      FoundProject: ($, { find }) => $.evolve({ find }),
      ShowedAll: ($) =>
        $.emit(Events.Searched({ text: noText })).run(
          narrow($.props.route, { group: undefined, ...noFacets }),
          focusSearch,
        ),
      ToggledMenu: ($, { menu, open }) =>
        $.evolve({
          menu: (current) => (open ? menu : current === menu ? null : current),
          find: "",
        }),
      ChangedView: ($, { view }) =>
        $.evolve({ saved: SaveState.Idle() }).run(
          Command.map(SavePreference.make({ patch: { sessions: view } }), (state) =>
            Message.FinishedSave({ state }),
          ),
        ),
      FinishedSave: ($, { state }) => $.evolve({ saved: state }),
      Folded: ($, { folded }) => $.evolve({ folded }),
      ToggledSession: ($, { session }) =>
        $.evolve({ opened: (opened) => toggleOpened(opened, session) }),
      RequestedMore: ($) => $.loadMore("sessions"),
      Read: ($, { refused }) => $.evolve({ refused }),
      Retried: ($) => $.run(refreshSessions.make({})),
    },
    subscriptions: ({ props }) => [
      props.shown && HtmlSubscription.shortcuts([{ key: "/", message: Message.RequestedSearch() }]),
    ],
    view: (h, { menu, folded, opened, saved, find, refused }) => {
      const { owner, purges, route, text } = h.props;
      const { projects, preferences } = h.queries;
      const sessions = keepLoadedPages(h.queries.sessions, ({ before }) => before !== null);
      const { search } = route;
      const day = AsyncResult.isSuccess(h.queries.day) ? h.queries.day.value : null;
      const places = loadedPlaces(projects);
      const group = shownGroup(search, places ?? noPlaces);
      const view = savedView(preferences);
      const typed = Redacted.value(text).trim();
      const searchable = isSearchable(text);
      const tooShort = typed !== "" && !searchable;

      const page = h.div.class(
        "mx-auto w-full max-w-repositories flex-1 space-y-4 px-4 pt-4 pb-16 sm:px-8",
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

      const counted = describeCounts(loadedValue(h.queries.counts), search, places ?? noPlaces);

      const facets = activeFacets(search, places ?? noPlaces);
      const narrowed = searchable || facets.length > 0;

      const filter = day !== null && places !== null ? sessionFilter(search, places, day) : null;
      const nothing = day !== null && places !== null && filter === null;

      const list = AsyncResult.isSuccess(sessions) && !nothing ? sessions.value : null;
      const more = list?.more ?? { _tag: "End" as const };
      const searching = searchable && (h.queries.typed.waiting || sessions.waiting);

      const toggleMenu = (name: typeof OpenMenu.Type) => (open: boolean) =>
        Message.ToggledMenu({ menu: name, open });

      const found = counted.found === null || searching ? null : plural(counted.found, "session");

      const status = tooShort
        ? `Type at least ${minSearchLength} characters to search.`
        : searching
          ? "Searching…"
          : found;

      const sections = list === null || day === null ? [] : sessionDays(list.items, day);

      return page.children(
        OverviewToolbar(h, {
          groups: {
            choices: counted.groups,
            saved: true,
            shown: true,
            selection: group,
            folded,
            onFold: (value) => Message.Folded({ folded: value }),
            onChoose: (selection) => Message.ChoseGroup({ selection }),
          },
          search: {
            inputRef: searchRef,
            label: "Search messages and tools",
            value: Redacted.value(text),
            onSearch: (value) => Message.Searched({ text: Redacted.make(value) }),
            onClear: Message.ClearedSearch(),
          },
          filterMenu: sessionFilterMenu(h, {
            search,
            counts: counted,
            find,
            triggerRef: filterButton,
            open: menu === "filter",
            onOpenChange: toggleMenu("filter"),
            onFind: (value) => Message.FoundProject({ find: value }),
            onChange: (patch) => Message.Filtered({ patch }),
          }),
          viewMenu: ViewMenu(h, {
            view,
            defaultView: defaultSessionsView,
            columns: sessionTableColumns,
            open: menu === "view",
            onOpenChange: toggleMenu("view"),
            onChange: (next) => Message.ChangedView({ view: next }),
          }),
          several: true,
        }),
        h.p
          .attr("role", "status")
          .class("sr-only")
          .children(
            tooShort || searching ? status : narrowed && found !== null && `${found} found`,
          ),
        (narrowed || tooShort) &&
          h.div
            .key("facets")
            .class("flex min-h-8 flex-wrap items-center gap-2 text-sm")
            .children(
              facets.map(({ id, label, patch }) =>
                h.button
                  .key(id)
                  .attrs({ type: "button", "aria-label": `Remove filter: ${label}` })
                  .on("click", Message.RemovedFilter({ patch }))
                  .class(
                    "inline-flex min-h-8 max-w-60 items-center gap-1.5 rounded-md border border-line bg-surface px-2.5 text-[0.8125rem] hover:bg-surface-raised",
                  )
                  .children(
                    h.span.class("truncate").children(label),
                    Icon(h, X, "size-3.5 shrink-0 text-ink-muted"),
                  ),
              ),
              h.span
                .key("found")
                .attr("aria-hidden", "true")
                .class("flex items-center gap-2 text-ink-muted tabular-nums")
                .children(searching && Spinner(h), status),
            ),
        saved._tag === "Failed" &&
          h.p.attr("role", "alert").class("text-sm text-danger").children(saved.message),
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
          list === null &&
          !nothing &&
          h.p
            .key("loading")
            .class("py-16 text-center text-sm text-ink-muted")
            .children("Loading sessions…"),
        list !== null &&
          day !== null &&
          filter !== null &&
          purges !== null &&
          h.div
            .key("sessions")
            .attr("aria-busy", sessions.waiting ? "true" : undefined)
            .class("@container space-y-5")
            .children(
              sections.map((section, index) =>
                daySection(h, section, {
                  day,
                  complete: index < sections.length - 1 || more._tag === "End",
                  branch: {
                    owner,
                    purges,
                    filter,
                    places: places ?? noPlaces,
                    text,
                    view,
                    opened,
                    onToggle: (session) => Message.ToggledSession({ session }),
                    onRefused: Message.Read({ refused: true }),
                  },
                }),
              ),
            ),
        (nothing || (list !== null && list.items.length === 0)) &&
          (narrowed || group !== null
            ? h.div
                .key("none")
                .class(emptyPanel)
                .children(
                  h.p
                    .attr("dir", "auto")
                    .children(searchable ? `No sessions match "${typed}".` : "No sessions match."),
                  Button(h, { onPress: Message.ShowedAll() }).children("Show all sessions"),
                )
            : h.div
                .key("empty")
                .class(emptyPanel)
                .children(
                  h.h2.class("text-lg font-semibold text-ink").children("No sessions yet"),
                  h.p
                    .class("max-w-md")
                    .children(
                      "Sessions appear here once a machine collects them. An admin chooses what each machine collects in Settings › Sessions.",
                    ),
                )),
        more._tag !== "End" &&
          h.div
            .key("more")
            .class("flex flex-col items-center gap-2 text-sm")
            .children(
              more._tag === "Failed" &&
                h.p
                  .attr("role", "alert")
                  .class("text-danger")
                  .children(describeFailure(more.error, "load more sessions")),
              Button(h, {
                disabled: more._tag === "Loading",
                focusableWhenDisabled: true,
                onPress: Message.RequestedMore(),
              }).children(
                more._tag === "Loading" && Spinner(h),
                more._tag === "Failed" ? "Try again" : "Show more sessions",
              ),
            ),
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
