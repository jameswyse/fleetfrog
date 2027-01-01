import { Equal, Redacted, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Mount, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";

import { AppRoute } from "#/app/routes.ts";
import { MachineIcons } from "#/rpc/Hub.ts";
import { isNextRefused, keepLoadedPages, loadedValue } from "#/rpc/keepLoaded.ts";
import { Button } from "#/ui/Button.ts";
import { clearsAppHeader } from "#/ui/clearsAppHeader.ts";
import { changedMenu, ContextMenu, ContextMenuChange, OpenContextMenu } from "#/ui/ContextMenu.ts";
import { keepRowFocus } from "#/ui/keepRowFocus.ts";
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

import { FilterBar } from "../overview/filters/FilterBar.ts";
import { isFiltered } from "../overview/filters/pageFilters.ts";
import { RowHeightButtons } from "../overview/LayoutButtons.ts";
import { LoadFailed } from "../overview/LoadFailed.ts";
import { emptyPanel, showMore } from "../overview/overviewFeedback.ts";
import { menuChoice, menuRow, DisplayOptions } from "../overview/overviewMenus.ts";
import {
  overviewSearch,
  searchButton,
  toolbarSearch,
  type OverviewSearch,
} from "../overview/overviewSearch.ts";
import { PhoneView, rememberDetails, watchPhoneView } from "../overview/phoneDetails.ts";
import { editView, preview, viewDraft } from "../overview/ViewDialog.ts";
import { CurrentPreferences } from "../preferences/PreferencesService.ts";
import { SavePreference, saveView } from "../preferences/SavePreference.ts";
import { viewSaveNotice } from "../preferences/viewSaveNotice.ts";
import { openedFrom } from "../projects/openedFrom.ts";
import { LiveProjects, reopenRefused } from "../projects/projectCommands.ts";
import { numbered } from "./eventPlace.ts";
import { sessionMoved } from "./SessionChangeDialog.ts";
import { sessionDaySection } from "./sessionDaySection.ts";
import { describeFailure, failureOf } from "./sessionFailure.ts";
import { noFilters, sessionFilters, SessionsPatch } from "./sessionFilters.ts";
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
import { sessionMenu, SessionRequest } from "./sessionMenu.ts";
import {
  CountSessions,
  isSearchable,
  ListSessions,
  LastSuccessfulCommand,
  refreshSessions,
  SearchText,
  Today,
  TypedText,
} from "./sessionQueries.ts";
import { SessionRequestDialog } from "./SessionRequestDialog.ts";
import { sessionHref, sessionTableColumns } from "./sessionRow.ts";
import { arrangeRows, HeldRows, holdRows, narrowSections } from "./sessionRows.ts";
import { describeCounts, describeSearched, sessionFilter, sessionTitle } from "./sessionsView.ts";
import { OpenedSessions, toggleOpened } from "./SessionTree.ts";
import { watchSessionReading } from "./watchSessionReading.ts";

export const SessionsRoute = AppRoute.subset(["Sessions"]);
export type SessionsRoute = typeof SessionsRoute.Type;

const Events = UiSchema.TaggedEnum({
  Searched: { text: SearchText },
  Narrowed: { search: SessionsPatch },
  Held: { held: Schema.NullOr(HeldRows) },
});

const Message = UiSchema.TaggedEnum({
  Resized: PhoneView.fields,
  Searched: { text: SearchText },
  RequestedSearch: {},
  SearchFocused: { focused: Schema.Boolean },
  ClosedSearch: {},
  ClearedSearch: {},
  Filtered: { patch: SessionsPatch },
  ShowedAll: {},
  FinishedSave: { state: SaveState },
  ToggledSession: { session: SessionId },
  ChangedActions: { change: ContextMenuChange },
  Requested: { request: SessionRequest },
  ClosedRequest: {},
  MovedSession: {},
  DeletedSession: {},
  RequestedMore: {},
  Read: { refused: Schema.Boolean },
  Refined: {},
  Interaction: {
    apply: Schema.optionalKey(SessionsView),
    details: Schema.optionalKey(Schema.Boolean),
    reading: Schema.optionalKey(Schema.Boolean),
    viewing: Schema.optionalKey(viewDraft(SessionsView)),
  },
  Purged: {},
  Retried: {},
});
type Message = typeof Message.Type;

const searchRef = Html.ref("Session search", "input");
const focusSearch = HtmlCommand.focus(searchRef, () => Component.noop);

const nestLabel = "Nest sessions agents started";

const orders = [
  { value: "active", label: "Last active" },
  { value: "started", label: "Started" },
] as const;

const narrowTo = (search: SessionsPatch) => Events.Narrowed({ search });

function listing({
  model,
  props,
  queries,
}: {
  readonly model: { readonly viewing: typeof Viewing.Type };
  readonly props: Parameters<typeof listArgs>[0];
  readonly queries: Parameters<typeof listArgs>[1] & {
    readonly typed: Parameters<typeof settled>[1];
  };
}) {
  return listArgs(settled(props, queries.typed), queries, preview(model.viewing));
}

const Viewing = viewDraft(SessionsView);

const menuOpen = (model: {
  readonly actions: OpenContextMenu | null;
  readonly viewing: typeof Viewing.Type;
  readonly request: SessionRequest | null;
}) => model.actions !== null || model.viewing !== null || model.request !== null;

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
    searchFocused: Schema.Boolean,
    ...PhoneView.fields,
    viewing: viewDraft(SessionsView),
    reading: Schema.Boolean,
    opened: OpenedSessions,
    refused: Schema.Boolean,
    refined: Schema.Boolean,
    held: Schema.NullOr(HeldRows),
    actions: Schema.NullOr(OpenContextMenu),
    request: Schema.NullOr(SessionRequest),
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
    lastCommand: {
      query: LastSuccessfulCommand,
      args: ({ queries }) => {
        const { sessions } = queries;

        if (!AsyncResult.isSuccess(sessions) || !sessions.value.items.length) {
          return undefined;
        }

        const listed = sessions.value.pages[0]?.listing;
        const words = sessions.value.pages.at(-1)?.words;

        return listed &&
          isSearchable(listed.text) &&
          listed.filter.projects?.length === 1 &&
          listed.filter.projects[0]
          ? { ...listed, ...(words && { words }) }
          : undefined;
      },
    },
  },
})
  .make({
    init: () => ({
      searchFocused: false,
      phone: false,
      details: false,
      viewing: null,
      reading: false,
      opened: [],
      refused: false,
      refined: false,
      held: null,
      actions: null,
      request: null,
    }),
    onPropsChange: ({ purges, shown, route, text }, previous) => {
      if (previous.purges !== null && purges !== previous.purges) {
        return Message.Purged();
      }

      return shown &&
        previous.shown &&
        !Equal.equals([route, text], [previous.route, previous.text])
        ? Message.Refined()
        : undefined;
    },
    update: {
      Resized: ($, { phone, details }) => $.evolve({ phone, details }),
      Searched: ($, { text }) => $.emit(Events.Searched({ text })),
      SearchFocused: ($, { focused }) => $.evolve({ searchFocused: focused }),
      ClosedSearch: ($) =>
        $.evolve({ searchFocused: false }).run(
          HtmlCommand.focus(searchButton, () => Component.noop),
        ),
      RequestedSearch: ($) =>
        $.evolve({ searchFocused: true })
          .run(focusSearch)
          .run(HtmlCommand.select(searchRef, () => Component.noop)),
      ClearedSearch: ($) =>
        $.evolve({ searchFocused: true })
          .emit(Events.Searched({ text: noText }))
          .run(focusSearch),
      Filtered: ($, { patch }) => $.emit(narrowTo(patch)),
      ShowedAll: ($) =>
        $.evolve({ searchFocused: true })
          .emit(Events.Searched({ text: noText }))
          .emit(narrowTo(noFilters))
          .run(focusSearch),
      FinishedSave: ($, { state }) => $.send(ToastProvider, viewSaveNotice("sessions", state)),
      ToggledSession: ($, { session }) =>
        $.evolve({ opened: (opened) => toggleOpened(opened, session) }),
      ChangedActions: ($, { change }) => $.evolve({ actions: changedMenu(change) }),
      Requested: ($, { request }) => $.evolve({ request, actions: null }),
      ClosedRequest: ($) => $.evolve({ request: null }),
      MovedSession: ($) =>
        $.evolve({ request: null }).send(ToastProvider, sessionMoved).run(refreshSessions.make({})),
      DeletedSession: ($) => $.evolve({ request: null }).run(refreshSessions.make({})),
      RequestedMore: ($) => $.loadMore("sessions"),
      Read: ($, { refused }) => {
        const paused = $.model.reading || !$.props.shown || menuOpen($.model);

        const held = holding(paused ? $.model.held : null, $);

        const target = $.model.actions?.target;
        const changed = $.evolve({ refused, held }).emit(Events.Held({ held }));

        if (target && held && !held.sessions.some(({ session }) => session === target)) {
          const closed = changed.evolve({ actions: null });

          return $.props.shown ? closed.evolve({ searchFocused: true }).run(focusSearch) : closed;
        }

        return changed;
      },
      Refined: ($) => $.evolve({ refined: true }),
      Interaction: (
        $,
        { reading = $.model.reading, viewing = $.model.viewing, apply, details = $.model.details },
      ) => {
        const next = $.evolve({ reading, viewing, details }).run(
          ...rememberDetails("sessions", { current: $.model.details, details }),
        );

        const updated = apply
          ? next.run(
              Command.map(saveView($.queries.preferences, "sessions", apply), (state) =>
                Message.FinishedSave({ state }),
              ),
            )
          : next;

        if (reading || !$.props.shown || menuOpen({ ...$.model, viewing })) {
          return updated;
        }

        const held = holding(null, $);

        return updated.evolve({ held }).emit(Events.Held({ held }));
      },
      Purged: ($) => {
        const held = holding(null, $);

        return $.evolve({ held }).emit(Events.Held({ held }));
      },
      Retried: ($) => $.run(refreshSessions.make({}), ...reopenRefused($.queries.projects)),
    },
    subscriptions: ({ props }) => [
      watchPhoneView("sessions", Message.Resized),
      props.shown &&
        props.project === null &&
        HtmlSubscription.shortcuts([{ key: "/", message: Message.RequestedSearch() }]),
    ],
    view: (
      h,
      {
        searchFocused,
        phone,
        details,
        viewing,
        reading,
        opened,
        refused,
        refined,
        held,
        actions,
        request,
      },
    ) => {
      const { owner, purges, route, text, project } = h.props;
      const { projects, preferences } = h.queries;
      const sessions = keepLoadedPages(h.queries.sessions, ({ before }) => before !== null);
      const { search } = route;
      const day = AsyncResult.isSuccess(h.queries.day) ? h.queries.day.value : null;
      const places = loadedPlaces(projects);
      const view = preview(viewing) ?? savedView(preferences);

      const changeView = (next: SessionsView) =>
        Message.Interaction({
          viewing: null,
          ...(!Equal.equals(view, next) && { apply: next }),
          ...(viewing?.details !== undefined && { details: viewing.details }),
        });

      const editing = viewing?.view ?? view;

      const edit = (next: SessionsView) =>
        Message.Interaction({ viewing: editView(viewing, next) });

      const offers = (column: SessionColumn) => project === null || column !== "project";

      const simple = phone && !(viewing?.preview ? (viewing.details ?? details) : details);
      const time = view.hiddenColumns.includes(view.order) ? "active" : view.order;
      const place = project === null ? "project" : "machine";

      const shownView: SessionsView = simple
        ? {
            ...view,
            compact: true,
            hiddenColumns: sessionTableColumns
              .filter(
                ({ column }) =>
                  column !== time && (column !== place || view.hiddenColumns.includes(column)),
              )
              .map(({ column }) => column),
          }
        : project === null
          ? view
          : { ...view, hiddenColumns: [...view.hiddenColumns, "project" as const] };

      const typed = Redacted.value(text).trim();
      const searchable = isSearchable(text);
      const tooShort = typed !== "" && !searchable;

      const page = h.div
        .onMount(
          watchSessionReading().pipe(Mount.map((busy) => Message.Interaction({ reading: busy }))),
        )
        .class(
          project === null
            ? "mx-auto w-full max-w-repositories flex-1 space-y-4 px-4 pt-4 pb-16 sm:px-8"
            : "space-y-4",
          clearsAppHeader,
        );

      const failure = refused ? new Denied() : failureOf(projects, sessions);

      const failed =
        failure !== undefined &&
        LoadFailed(h, {
          key: "failure",
          props: {
            message: describeFailure(failure, "load sessions"),
            waiting: projects.waiting || sessions.waiting,
          },
          onEmit: () => Message.Retried(),
        });

      if (failure?._tag === "Denied") {
        return page.children(failed);
      }

      const counted = describeCounts(
        loadedValue(h.queries.counts),
        search,
        places ?? noPlaces,
        project,
      );

      const filters = sessionFilters({
        icons: loadedValue(h.queries.icons) ?? [],
        search,
        counts:
          searchable && /\s/u.test(typed)
            ? describeCounts(null, search, places ?? noPlaces, project, [
                ...counted.machines.map(({ value }) => value),
                ...(loadedValue(sessions)?.items.map(({ machine }) => machine) ?? []),
              ])
            : counted,
        places: places ?? noPlaces,
        project,
        onChange: (patch) => Message.Filtered({ patch }),
      });

      const filter =
        day !== null && places !== null
          ? sessionFilter(inProject(search, project), places, day)
          : null;

      const nothing = day !== null && places !== null && filter === null;

      const list = AsyncResult.isSuccess(sessions) && !nothing ? sessions.value : null;
      const requested = listing({ props: h.props, queries: h.queries, model: { viewing } });

      const answersEarlierRequest =
        (searchable && h.queries.typed.waiting) ||
        (requested !== undefined && !Equal.equals(list?.pages[0]?.listing, requested));

      const searching =
        searchable && !nothing && failure === undefined && (answersEarlierRequest || list === null);

      const { lastCommand } = h.queries;

      const command =
        searchable &&
        !searching &&
        !failure &&
        AsyncResult.isSuccess(lastCommand) &&
        !lastCommand.waiting &&
        Equal.equals(lastCommand.value.listing, requested)
          ? lastCommand.value.command
          : undefined;

      const searchedTo = list?.pages.at(-1)?.searchedTo;

      const paused =
        searchedTo === undefined || day === null ? null : describeSearched(searchedTo, day.zone);

      const isCounted = !searching && !(searchable && h.queries.counts.waiting);

      const last = list?.pages.at(-1);
      const total = list && last?.words && last.before === null ? list.items.length : counted.found;
      const found = total === null || !isCounted ? null : plural(total, "session");

      const unmatched =
        paused === null ? `No sessions match "${typed}".` : `No matches for "${typed}" yet.`;

      const loaded =
        list === null || day === null
          ? []
          : arrangeRows(
              viewing?.preview ? null : held,
              list,
              viewing?.preview ? view.order : (held?.listing.order ?? view.order),
              day,
            );

      const sections =
        answersEarlierRequest && requested !== undefined
          ? narrowSections(loaded, requested.filter)
          : loaded;

      const target = sections
        .flatMap(({ items }) => items)
        .find(({ session }) => session === actions?.target);

      const emptied = answersEarlierRequest && sections.length === 0;
      const awaitsRows = list === null || (emptied && !searchable);
      const more = list === null || emptied ? { _tag: "End" as const } : list.more;

      const searchOptions: OverviewSearch<Message> = {
        shortcut: project === null,
        inputRef: searchRef,
        label: "Search sessions",
        value: Redacted.value(text),
        maxLength: maxSearchLength,
        onSearch: (value) => Message.Searched({ text: Redacted.make(value) }),
        onClear: Message.ClearedSearch(),
      };

      return page.children(
        FilterBar(h, {
          toolbar: project === null,
          key: "filters",
          shown: h.props.shown,
          status: {
            text: found,
            hint: tooShort ? `Type at least ${minSearchLength} characters to search.` : null,
            note: tooShort ? null : paused,
            searching,
          },
          filters,
          onClear: Message.Filtered({ patch: noFilters }),
          search:
            project === null
              ? toolbarSearch(h, {
                  ...searchOptions,
                  focused: searchFocused,
                  onFocus: Message.SearchFocused({ focused: true }),
                  onBlur: Message.SearchFocused({ focused: false }),
                  onOpen: Message.RequestedSearch(),
                  onClose: Message.ClosedSearch(),
                })
              : overviewSearch(h, searchOptions),
          actions: [
            RowHeightButtons(h, view, changeView),
            DisplayOptions(h, {
              view,
              defaultView: defaultSessionsView,
              columns: sessionTableColumns,
              offers,
              order: [
                menuChoice(h, {
                  legend: "Order",
                  choices: orders,
                  value: editing.order,
                  onChange: (order) => edit({ ...editing, order }),
                }),
              ],
              grouping: [
                !searchable &&
                  h.div.class(menuRow).children(
                    h.span.attr("aria-hidden", "true").children(nestLabel),
                    Switch(h, {
                      label: nestLabel,
                      checked: editing.nested,
                      onToggle: (nested) => edit({ ...editing, nested }),
                    }),
                  ),
              ],
              ...(phone && { phoneDetails: details }),
              draft: viewing,
              onDraft: (draft) => Message.Interaction({ viewing: draft }),
              onApply: changeView,
            }),
          ],
        }),
        RefreshNotice(h, {
          subject: "the session list",
          results: [h.queries.sessions, h.queries.counts],
          onRetry: Message.Retried(),
        }),
        failed,
        command &&
          h.a
            .key("last-command")
            .attr(
              "href",
              AppRoute.Session.href({
                params: { session: command.session },
                search: {
                  ...openedFrom(project),
                  at: command.prompt,
                  ...numbered(command.numbering),
                  view: "timeline",
                  step: `tool-${command.ordinal}`,
                },
              }),
            )
            .class("group flex min-h-11 min-w-0 flex-col justify-center gap-1 text-sm")
            .children(
              h.span
                .class("truncate text-ink-muted")
                .children(
                  command.title
                    ? `Last successful command in ${command.title}`
                    : "Last successful command",
                ),
              h.code
                .class("line-clamp-2 wrap-anywhere text-accent-text group-hover:underline")
                .children(command.summary),
            ),
        failure === undefined &&
          awaitsRows &&
          (list === null || sessions.waiting) &&
          !nothing &&
          (refined
            ? !searching && PanelLoading(h, "Loading sessions…")
            : project === null
              ? pageLoadingMark(h, "Hub")
              : paneLoadingMark(h, "Hub")),
        list !== null &&
          day !== null &&
          filter !== null &&
          purges !== null &&
          ContextMenu(h, {
            key: "session-actions",
            label: "Actions for " + (target === undefined ? "session" : sessionTitle(target)),
            open: actions,
            sections:
              target === undefined
                ? []
                : sessionMenu(h, target, {
                    href: sessionHref(target, text, project),
                    snapshot: loadedValue(projects),
                    send: (wanted) => Message.Requested({ request: wanted }),
                  }),
            onChange: (change) => Message.ChangedActions({ change }),
            view: (area) =>
              h.div
                .attr("aria-busy", answersEarlierRequest ? "true" : undefined)
                .class("@container/list space-y-5 transition-opacity aria-busy:opacity-50")
                .attr("data-session-rows", "")
                .onMount(keepRowFocus())
                .children(
                  sections.map((section, index) =>
                    sessionDaySection(h, section, {
                      day,
                      heading: project === null ? "h2" : "h3",
                      complete: index < sections.length - 1 || more._tag === "End",
                      branch: {
                        owner,
                        purges,
                        reading: reading || menuOpen({ actions, viewing, request }),
                        filter,
                        places: places ?? noPlaces,
                        icons: loadedValue(h.queries.icons) ?? [],
                        text,
                        view: shownView,
                        phone,
                        opened,
                        project,
                        menu: { area },
                        onToggle: (session) => Message.ToggledSession({ session }),
                        onRequest: (wanted) => Message.Requested({ request: wanted }),
                      },
                    }),
                  ),
                ),
          }),
        request !== null &&
          purges !== null &&
          SessionRequestDialog(h, {
            key: "request",
            props: { owner, purges, request, snapshot: loadedValue(projects) },
            onEmit: {
              Closed: () => Message.ClosedRequest(),
              Moved: () => Message.MovedSession(),
              Deleted: () => Message.DeletedSession(),
            },
          }),
        (nothing || (!awaitsRows && list.items.length === 0)) &&
          (searchable || isFiltered(filters)
            ? h.div
                .key("none")
                .class(emptyPanel)
                .children(
                  h.p.attr("dir", "auto").children(searchable ? unmatched : "No sessions match."),
                  paused === null &&
                    Button(h, {
                      className: "max-md:min-h-11",
                      onPress: Message.ShowedAll(),
                    }).children("Show all sessions"),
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
                        ? "Admins can add machines in Fleet and choose what to collect in Settings › Sessions."
                        : "Start one in a linked repository or folder.",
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
      LastSuccessfulCommand.layer,
      CountSessions.layer,
    ]),
  );
