import { DateTime, Effect, Equal, Redacted, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head, Router, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { ArrowLeft, ArrowUpRight, ChevronDown, ChevronUp, CornerLeftUp, Search } from "lucide";

import { AppRoute, type SessionOrigin } from "#/app/routes.ts";
import { MachineIcons } from "#/rpc/Hub.ts";
import { isNextRefused, keepLoaded, keepLoadedPages, loadedValue } from "#/rpc/keepLoaded.ts";
import { backToList } from "#/ui/backToList.ts";
import { Button, Spinner } from "#/ui/Button.ts";
import { dateAndTime } from "#/ui/dateFormats.ts";
import { focusNewRows } from "#/ui/focusNewRows.ts";
import { formatDuration } from "#/ui/formatDuration.ts";
import { Icon } from "#/ui/Icon.ts";
import { ListPanelLayout } from "#/ui/ListPanelLayout.ts";
import { pageLoadingMark, paneLoadingMark } from "#/ui/Loading.ts";
import { MachineLabel } from "#/ui/machineIcons/MachineLabel.ts";
import { notice } from "#/ui/notice.ts";
import { plural } from "#/ui/plural.ts";
import { ProjectLabel } from "#/ui/ProjectLabel.ts";
import { RefreshNotice } from "#/ui/RefreshNotice.ts";
import { SearchBox } from "#/ui/SearchBox.ts";
import { Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { Count } from "@fleetfrog/protocol/domain/count";
import {
  maxSearchLength,
  MessagePlace,
  minSearchLength,
  mostSessionMatches,
  ProjectId,
  SessionCost,
} from "@fleetfrog/protocol/domain/history";

import { LoadFailed } from "../overview/LoadFailed.ts";
import { phoneWidth } from "../overview/phoneDetails.ts";
import { CurrentPreferences } from "../preferences/PreferencesService.ts";
import { LiveProjects } from "../projects/projectCommands.ts";
import { RecordForm } from "../projects/RecordForm.ts";
import { compactNumber, describeCost } from "../usage/usageLabels.ts";
import {
  conversationEvent,
  conversationEvents,
  conversationTurn,
  recordDecision,
} from "./conversation.ts";
import { movedPlace, numbered } from "./eventPlace.ts";
import { providersOn } from "./otherProviders.ts";
import { listPrompts, openingText, ownPrompts } from "./outline/promptDays.ts";
import { PromptsSidebar } from "./outline/PromptsSidebar.ts";
import { PromptSteps } from "./outline/PromptSteps.ts";
import { describeCopies, sessionMoved } from "./SessionChangeDialog.ts";
import { describeFailure, failureOf } from "./sessionFailure.ts";
import {
  listArgs,
  loadedPlaces,
  noPlaces,
  noText,
  savedView,
  settledText,
  typedArgs,
} from "./sessionList.ts";
import { SessionOptions } from "./SessionOptions.ts";
import { backFrom, originOf } from "./sessionOrigin.ts";
import {
  FindInSession,
  FoundText,
  isSearchable,
  lengthOf,
  ListSessions,
  ReadConversation,
  ReadOutline,
  ReadPromptTotals,
  invalidateConversation,
  refreshReader,
  refreshSessions,
  SearchText,
  Today,
  TypedText,
} from "./sessionQueries.ts";
import { incompleteNote, placeOf } from "./sessionRow.ts";
import { arrangeRows, HeldRows, holdRows } from "./sessionRows.ts";
import { sessionSaves } from "./SessionSaves.ts";
import { instant, machineName, projectOf, sessionTitle, starterText } from "./sessionsView.ts";
import { anchorOf, sessionTurns, startFor } from "./sessionTurns.ts";
import {
  isTimed,
  SessionView,
  SessionViewSwitch,
  shownView,
  viewOf,
  wholeSession,
} from "./SessionViewSwitch.ts";
import { SessionTimeline } from "./timeline/SessionTimeline.ts";
import { StartedTimeline } from "./timeline/StartedTimeline.ts";

import type { Query } from "effect/ui";

import type { ClientError } from "#/rpc/OwnerClient.ts";
import type {
  ConversationPage,
  SessionMatches,
  SessionOutline,
  StartedBy,
} from "@fleetfrog/protocol/domain/history";

const SessionRoute = AppRoute.subset(["Session"]);
type SessionRoute = typeof SessionRoute.Type;

const KnownOutline = Schema.Struct({
  events: Count,
  eventsWithSubagents: Count,
  activityVersion: Schema.String,
  counted: Schema.Boolean,
  cost: Schema.NullOr(SessionCost),
});

const DecisionSource = Schema.Struct({ project: ProjectId, message: MessagePlace });
const recorded = notice("record-decision");

const Message = UiSchema.TaggedEnum({
  Outlined: KnownOutline.fields,
  ReadOn: {},
  Loaded: { refused: Schema.Boolean },
  Opened: { at: Count, match: Schema.NullOr(FoundText), keepFocus: Schema.Boolean },
  Searched: { text: SearchText },
  Resized: { phone: Schema.Boolean },
  ToggledDetails: {},
  ClosedSearch: {},
  RequestedSearch: {},
  ClearedSearch: {},
  ChangedPlace: { from: SessionView },
  OpenedTimeline: { view: Schema.Literals(["timeline", "sessions"]) },
  RequestedMore: {},
  StartedRecording: DecisionSource.fields,
  StoppedRecording: {},
  Recorded: { announcement: Schema.String },
  Retried: {},
  Moved: {},
  Outdated: {},
  Deleted: {},
});
type Message = typeof Message.Type;

const whole = new Intl.NumberFormat();

const heading = Html.ref("Session title", "h1");
const focusHeading = HtmlCommand.focus(heading, () => Component.noop);

function show(ordinal: number, { keepFocus }: { readonly keepFocus: boolean }) {
  const event = conversationEvent.at(ordinal);
  const scroll = HtmlCommand.scrollIntoView(event, () => Component.noop, { block: "start" });

  return keepFocus
    ? [scroll]
    : [scroll, HtmlCommand.focus(event, () => Component.noop, { preventScroll: true })];
}

const returnToMessage = (recording: typeof DecisionSource.Type | null) =>
  recording === null
    ? []
    : [HtmlCommand.focus(recordDecision.at(recording.message.ordinal), () => Component.noop)];

const searchButton = Html.ref("Find in session", "button");
const searchRef = Html.ref("Search this session", "input");
const focusSearch = HtmlCommand.focus(searchRef, () => Component.noop, { preventScroll: true });

const noMatch = { offset: undefined, length: undefined };

function leavePlace(route: SessionRoute, text: typeof SearchText.Type) {
  return isSearchable(text) || route.search.offset === undefined
    ? []
    : [Router.patchSearch(AppRoute, route, noMatch, { history: "replace" }).pipe(Command.asNoop)];
}

const promptHeading = Html.ref("Timeline prompt", "h2");
const focusPrompt = HtmlCommand.focus(promptHeading, () => Component.noop);

const pageTool =
  "grid size-9 max-md:size-[44px] shrink-0 place-items-center rounded-md border border-line bg-surface hover:bg-surface-raised";

const openInT3Code = <M>(h: Html.H<M>, link: string) =>
  h.a
    .key("t3-code")
    .attrs({ href: link, target: "_blank", rel: "noopener noreferrer" })
    .class(
      "inline-flex min-h-11 items-center justify-center gap-1 font-medium whitespace-nowrap max-md:ms-auto max-md:gap-0.5 max-md:text-accent-text max-md:hover:underline md:row-span-2 md:min-h-9 md:gap-1.5 md:justify-self-start md:rounded-md md:border md:border-line md:bg-surface md:ps-3 md:pe-2.5 md:text-sm md:hover:bg-surface-raised",
    )
    .children(
      h.span.children(h.span.class("max-md:sr-only").children("Open in "), "T3 Code"),
      Icon(h, ArrowUpRight, "size-3.5"),
      h.span.class("sr-only").children(" (opens in a new tab)"),
    );

function originLink<M>(
  h: Html.H<M>,
  session: NonNullable<StartedBy["session"]>,
  label: string,
  search: SessionOrigin,
  place: SessionOutline["startingPrompt"] = null,
) {
  return h.a
    .attr(
      "href",
      AppRoute.Session.href({
        params: { session },
        search: {
          ...search,
          ...(place && { at: place.ordinal, ...numbered(place.numbering) }),
        },
      }),
    )
    .class(
      "flex w-fit max-w-full items-center gap-1.5 text-[0.8125rem] font-medium text-accent-text hover:underline",
    )
    .children(
      Icon(h, CornerLeftUp, "size-3.5 shrink-0 rtl:-scale-x-100"),
      h.span.attr("dir", "auto").class("truncate").children(label),
    );
}

function starterLine<M>(
  h: Html.H<M>,
  startedBy: StartedBy,
  place: SessionOutline["startingPrompt"],
  search: SessionOrigin,
) {
  const { kind, session } = startedBy;

  if (session === null) {
    return h.p
      .class("text-[0.8125rem] text-ink-muted")
      .children(
        kind === "subagent"
          ? "Subagent. FleetFrog doesn’t have the session that started it."
          : "Started by another agent. FleetFrog can’t tell which session.",
      );
  }

  return originLink(h, session, starterText(startedBy), search, place);
}

function latestCopyLine<M>(
  h: Html.H<M>,
  latest: NonNullable<SessionOutline["session"]["latest"]>,
  search: SessionOrigin,
) {
  return h.p
    .key("latest")
    .class("text-[0.8125rem]")
    .children(
      "This is an earlier copy. The conversation continues in a later one. ",
      h.a
        .attr("href", AppRoute.Session.href({ params: { session: latest }, search }))
        .class("font-medium text-accent-text underline underline-offset-2 hover:decoration-2")
        .children("Open the latest copy"),
    );
}

function earlierCopiesList<M>(
  h: Html.H<M>,
  copies: SessionOutline["earlierCopies"],
  view: "timeline" | undefined,
  search: SessionOrigin,
) {
  return h.details
    .key("earlier-copies")
    .class("text-[0.8125rem]")
    .children(
      h.summary
        .class("w-fit cursor-pointer text-ink-muted hover:text-ink")
        .children(
          copies.some(({ onlyHere }) => onlyHere.length > 0)
            ? "Some of this conversation is only in earlier copies"
            : "Earlier copies",
        ),
      h.ul.class("mt-1 max-h-60 max-w-prose space-y-1.5 overflow-y-auto ps-4").children(
        copies.map(({ session, numbering, activeAt, prompts, onlyHere }) =>
          h.li.key(session).children(
            h.a
              .attr(
                "href",
                AppRoute.Session.href({
                  params: { session },
                  search: { ...search, ...(view && { view }) },
                }),
              )
              .class("inline-block py-0.5 font-medium text-accent-text hover:underline")
              .children(
                activeAt === null
                  ? "Undated copy"
                  : `Copy up to ${dateAndTime.format(new Date(activeAt))}`,
              ),
            h.span.class("ps-2 text-ink-muted tabular-nums").children(plural(prompts, "prompt")),
            onlyHere.length > 0 &&
              h.ul.class("ps-4").children(
                onlyHere.map(({ ordinal, text }) =>
                  h.li.key(String(ordinal)).children(
                    h.a
                      .attrs({
                        href: AppRoute.Session.href({
                          params: { session },
                          search: { ...search, at: ordinal, ...numbered(numbering) },
                        }),
                        dir: "auto",
                      })
                      .class("line-clamp-2 py-0.5 text-accent-text hover:underline")
                      .children(text?.trim() || "A tool result or notice"),
                  ),
                ),
              ),
          ),
        ),
      ),
    );
}

interface Conversation {
  readonly pages: ReadonlyArray<typeof ConversationPage.Type>;
  readonly items: ReadonlyArray<(typeof ConversationPage.Type.entries)[number]>;
}

function loadedPlace(conversation: Conversation | null, start: number | null, at: number) {
  if (start === null || at < start || conversation === null) {
    return null;
  }

  const { pages, items } = conversation;
  const next = pages.at(-1)?.next ?? null;

  return next === null || at < next ? (anchorOf(sessionTurns(items), at) ?? null) : null;
}

function showMoreEvents(h: Html.H<Message>, more: Query.More<ClientError>) {
  return (
    more._tag !== "End" &&
    h.div
      .key("more")
      .onMount(focusNewRows({ rows: conversationEvents }))
      .class("space-y-2")
      .children(
        more._tag === "Failed" &&
          h.p
            .attr("role", "alert")
            .class("text-danger")
            .children(describeFailure(more.error, "load more of this session")),
        Button(h, {
          disabled: more._tag === "Loading",
          focusableWhenDisabled: true,
          onPress: Message.RequestedMore(),
        }).children(
          more._tag === "Loading" && Spinner(h),
          more._tag === "Failed" ? "Try again" : "Show more",
        ),
      )
  );
}

function settledValue<A>(result: AsyncResult.AsyncResult<A, ClientError>) {
  return result.waiting ? null : loadedValue(result);
}

type Match = (typeof SessionMatches.Type)[number];

function matchesAround(
  matches: ReadonlyArray<Match>,
  place: { readonly ordinal: number; readonly match: FoundText | null } | null,
) {
  const at = place?.ordinal ?? -1;
  const offset = place?.match?.offset ?? -1;

  const reached = matches.findLastIndex(
    (match) => match.ordinal < at || (match.ordinal === at && match.offset <= offset),
  );

  const last = matches[reached];
  const isCurrent = last !== undefined && last.ordinal === at && last.offset === offset;

  return {
    current: isCurrent ? reached : null,
    previous: matches[isCurrent ? reached - 1 : reached],
    next: matches[reached + 1],
  };
}

function describeMatches<M>(h: Html.H<M>, count: number | null, current: number | null) {
  if (count === null) {
    return h.span.class("appears-late").children("Searching…");
  }

  if (count === 0) {
    return "No matches";
  }

  const total = whole.format(count) + (count === mostSessionMatches ? "+" : "");

  return current === null
    ? `${total} ${count === 1 ? "match" : "matches"}`
    : [h.span.class("sr-only").children("Match "), `${whole.format(current + 1)} of ${total}`];
}

const refreshConversation = Command.make(
  "Sessions/refreshConversation",
  { args: { readOn: Schema.Boolean } },
  ({ readOn }) =>
    invalidateConversation.pipe(Effect.as(readOn ? Message.ReadOn() : Component.noop)),
);

const listing = ({
  props,
  queries,
}: {
  readonly props: Omit<Parameters<typeof listArgs>[0], "route" | "project"> &
    Parameters<typeof backFrom>[0];
  readonly queries: Parameters<typeof listArgs>[1];
}) =>
  listArgs(
    { ...props, route: props.overview, project: props.route.search.project ?? null },
    queries,
  );

export const SessionReader = Html.component({
  name: "SessionReader",
  props: Schema.Struct({
    owner: Schema.String,
    purges: Schema.NullOr(Count),
    route: SessionRoute,
    overview: AppRoute.subset(["Sessions"]),
    library: AppRoute.subset(["Library"]),
    text: SearchText,
    held: Schema.NullOr(HeldRows),
  }),
  model: Schema.Struct({
    phone: Schema.Boolean,
    details: Schema.Boolean,
    searching: Schema.Boolean,
    start: Schema.NullOr(Count),
    known: Schema.NullOr(KnownOutline),
    locating: Schema.Boolean,
    keepFocus: Schema.Boolean,
    refused: Schema.Boolean,
    opened: Schema.Boolean,
    text: SearchText,
    recording: Schema.NullOr(DecisionSource),
  }),
  message: Message,
  reads: { toasts: { provider: ToastProvider, optional: true } },
  queries: {
    icons: { query: MachineIcons, args: () => ({}) },
    projects: { query: LiveProjects, args: ({ props }) => ({ owner: props.owner }) },
    day: { query: Today, args: () => ({}) },
    preferences: { query: CurrentPreferences, args: () => ({}) },
    sessions: {
      query: ListSessions,
      args: ($) => ($.model.phone && !$.model.details ? undefined : listing($)),
    },
    outline: {
      query: ReadOutline,
      args: ({ props: { owner, purges, route } }) =>
        purges === null ? undefined : { owner, purges, session: route.params.session },
      onChange: (result) =>
        AsyncResult.isSuccess(result) && !result.waiting
          ? Message.Outlined({
              events: result.value.session.events,
              eventsWithSubagents: result.value.eventsWithSubagents,
              activityVersion: result.value.activityVersion,
              counted: result.value.counted,
              cost: result.value.cost,
            })
          : undefined,
    },
    conversation: {
      query: ReadConversation,
      args: ({ model: { start }, props: { owner, purges, route } }) =>
        purges === null || start === null || viewOf(route) !== "conversation"
          ? undefined
          : { owner, purges, session: route.params.session, from: start },
      onChange: (result) =>
        AsyncResult.isSuccess(result) && !result.waiting
          ? Message.Loaded({ refused: isNextRefused(result.value) })
          : undefined,
    },
    totals: {
      query: ReadPromptTotals,
      args: ({ props: { owner, purges, route } }) =>
        purges === null || !isTimed(viewOf(route))
          ? undefined
          : { owner, purges, session: route.params.session },
    },
    typed: { query: TypedText, debounce: "250 millis", args: ({ model }) => typedArgs(model) },
    found: {
      query: FindInSession,
      dropPrevious: true,
      args: ({ props: { owner, purges, route }, queries }) => {
        const text = settledText(queries.typed);

        return purges === null || !isSearchable(text) || viewOf(route) !== "conversation"
          ? undefined
          : { owner, purges, session: route.params.session, text };
      },
    },
  },
})
  .make({
    init: ({ props }) => ({
      phone: false,
      details: false,
      searching: Redacted.value(props.text) !== "",
      start: props.route.search.at === undefined ? 0 : null,
      known: null,
      locating: props.route.search.at !== undefined && viewOf(props.route) === "conversation",
      keepFocus: false,
      refused: false,
      opened: viewOf(props.route) !== "conversation",
      text: props.text,
      recording: null,
    }),
    onPropsChange: ({ route }, previous) =>
      route.search.at === previous.route.search.at &&
      route.search.view === previous.route.search.view
        ? undefined
        : Message.ChangedPlace({ from: viewOf(previous.route) }),
    update: {
      Outlined: ($, { _tag: _, ...latest }) => {
        const outline = loadedValue($.queries.outline);
        const { route } = $.props;
        const { start, known } = $.model;
        const moved = outline && movedPlace(route.search, outline);
        const at = moved?.at ?? route.search.at;

        const placed = $.evolve({
          known: latest,
          ...((start === null || moved !== null) &&
            outline !== null && { start: startFor(outline.prompts, at ?? 0) }),
        });

        const next = moved
          ? placed.run(
              Router.patchSearch(AppRoute, route, moved, { history: "replace" }).pipe(
                Command.asNoop,
              ),
            )
          : placed;

        if (known === null) {
          if (at === undefined) {
            return next.run(focusHeading);
          }

          return viewOf(route) === "conversation" ? next : next.run(focusPrompt);
        }

        const { conversation, found, totals } = $.queries;

        const pages = loadedValue(conversation);
        const atEnd = pages?.pages.at(-1)?.next === null;
        const missedPage = pages?.more._tag === "Failed";

        const failed = missedPage || failureOf(conversation, found, totals) !== undefined;

        const changed =
          viewOf($.props.route) === "conversation"
            ? known.events !== latest.events || known.activityVersion !== latest.activityVersion
            : !Equal.equals(known, latest);

        return !changed && !failed
          ? next
          : next.run(refreshConversation.make({ readOn: missedPage || atEnd }));
      },
      ReadOn: ($) => $.loadMore("conversation"),
      Loaded: ($, { refused }) => {
        const { at } = $.props.route.search;
        const { conversation } = $.queries;
        const next = $.evolve({ refused, opened: true });

        if (!$.model.locating || at === undefined || !AsyncResult.isSuccess(conversation)) {
          return next;
        }

        const place = loadedPlace(conversation.value, $.model.start, at);

        if (place !== null) {
          return next.evolve({ locating: false }).run(...show(place, $.model));
        }

        const { more } = conversation.value;

        if (more._tag === "Loading") {
          return next;
        }

        return more._tag === "Available"
          ? next.loadMore("conversation")
          : next.evolve({ locating: false });
      },
      OpenedTimeline: ($, { view }) =>
        $.run(
          Router.patchSearch(
            AppRoute,
            $.props.route,
            view === "sessions" ? { view, step: undefined, subagent: undefined } : { view },
            { history: "push", scroll: true },
          ).pipe(Command.asNoop),
        ),
      ChangedPlace: ($, { from }) => {
        const { route } = $.props;
        const { at } = route.search;
        const view = viewOf(route);
        const changedView = view !== from;

        if (view !== "conversation") {
          const next = $.evolve({ locating: false, keepFocus: false });

          return from === "conversation" || $.model.keepFocus ? next : next.run(focusPrompt);
        }

        if (at === undefined) {
          const shown = $.evolve({ start: 0, locating: false });

          return changedView ? shown : shown.run(focusHeading);
        }

        const keepFocus = $.model.keepFocus && !changedView;

        const conversation = settledValue($.queries.conversation);
        const place = loadedPlace(conversation, $.model.start, at);

        if (place !== null) {
          return $.evolve({ locating: false }).run(...show(place, { keepFocus }));
        }

        const outline = loadedValue($.queries.outline);
        const start = outline && startFor(outline.prompts, at);
        const next = $.evolve({ start, locating: true, keepFocus });

        return start === $.model.start && conversation?.more._tag === "Available"
          ? next.loadMore("conversation")
          : next;
      },
      Opened: ($, { at, match, keepFocus }) => {
        const { route } = $.props;
        const next = $.evolve({ keepFocus });
        const { numbering } = loadedValue($.queries.outline)?.session ?? {};

        const patch = {
          at,
          numbering: numbering || undefined,
          ...(match ?? noMatch),
          step: undefined,
          subagent: undefined,
        };

        const open = (changes: typeof patch & { readonly view?: "timeline" | undefined }) =>
          Router.patchSearch(AppRoute, route, changes, {
            history: keepFocus ? "replace" : "push",
          }).pipe(Command.asNoop);

        if (viewOf(route) === "sessions") {
          return next.run(open({ ...patch, view: "timeline" }));
        }

        if (viewOf(route) === "saved") {
          return next.run(open({ ...patch, view: undefined }));
        }

        const moved =
          match !== null &&
          (match.offset !== route.search.offset || match.length !== route.search.length);

        if (route.search.at !== at || moved) {
          return next.run(open(patch));
        }

        if (viewOf(route) === "timeline") {
          return next.run(focusPrompt);
        }

        const place = loadedPlace(settledValue($.queries.conversation), $.model.start, at);

        return place === null ? next : next.run(...show(place, { keepFocus }));
      },
      Resized: ($, { phone }) => $.evolve({ phone }),
      ToggledDetails: ($) => $.evolve({ details: !$.model.details }),
      ClosedSearch: ($) =>
        $.evolve({ searching: false, text: noText }).run(
          HtmlCommand.focus(searchButton, () => Component.noop, { preventScroll: true }),
          ...leavePlace($.props.route, noText),
        ),
      Searched: ($, { text }) =>
        $.evolve({ text, searching: true }).run(...leavePlace($.props.route, text)),
      RequestedSearch: ($) =>
        $.evolve({ searching: true })
          .run(focusSearch)
          .run(HtmlCommand.select(searchRef, () => Component.noop)),
      ClearedSearch: ($) =>
        $.evolve({ text: noText }).run(focusSearch, ...leavePlace($.props.route, noText)),
      RequestedMore: ($) => $.loadMore("conversation"),
      StartedRecording: ($, { project, message }) =>
        $.evolve({ recording: { project, message } }).send(ToastProvider, recorded.cleared),
      StoppedRecording: ($) =>
        $.evolve({ recording: null }).run(...returnToMessage($.model.recording)),
      Recorded: ($, { announcement }) =>
        $.evolve({ recording: null })
          .run(...returnToMessage($.model.recording))
          .send(ToastProvider, recorded.confirmed(announcement)),
      Retried: ($) => $.run(refreshReader.make({})),
      Moved: ($) =>
        $.send(ToastProvider, sessionMoved).run(refreshReader.make({}), refreshSessions.make({})),
      Outdated: ($) => $.run(refreshReader.make({}), refreshSessions.make({})),
      Deleted: ($) =>
        $.run(
          Router.replace(AppRoute, backFrom($.props).route).pipe(Command.asNoop),
          refreshSessions.make({}),
        ),
    },
    subscriptions: ({ props }) => [
      HtmlSubscription.onMediaQuery(phoneWidth, (phone) => Message.Resized({ phone })),
      viewOf(props.route) === "conversation" &&
        HtmlSubscription.shortcuts([{ key: "/", message: Message.RequestedSearch() }]),
    ],
    head: ({ queries }) => {
      const outline = loadedValue(queries.outline);

      return outline === null ? [] : [Head.title(sessionTitle(outline.session) + " · FleetFrog")];
    },
    view: (h, { phone, details, searching, start, refused, opened, text, recording }) => {
      const { owner, purges, route } = h.props;
      const { sessions, projects, preferences, day } = h.queries;
      const outlined = keepLoaded(h.queries.outline);
      const conversation = keepLoadedPages(h.queries.conversation, ({ next }) => next !== null);
      const found = keepLoaded(h.queries.found);
      const id = route.params.session;
      const { at } = route.search;
      const within = originOf(route.search);
      const { route: backTo, label: backLabel } = backFrom(h.props);
      const back = AppRoute.print(backTo);
      const outline = AsyncResult.isSuccess(outlined) ? outlined.value : null;
      const failure = refused ? new Denied() : failureOf(outlined, conversation);

      const backLink = h.a
        .attrs({ href: back, "aria-label": backLabel, title: backLabel })
        .class(
          "grid size-9 shrink-0 place-items-center rounded-md text-ink-muted hover:bg-surface-raised hover:text-ink",
        )
        .onMount(backToList())
        .children(Icon(h, ArrowLeft, "size-4.5 rtl:-scale-x-100"));

      if (failure !== undefined || outline === null || purges === null) {
        return ListPanelLayout(h, {
          heading: h.h1
            .attrs({ tabindex: "-1", autofocus: "" })
            .class("sr-only")
            .children("Session"),
          list: null,
          layout: "padded",
          panel: [
            backLink,
            failure === undefined
              ? pageLoadingMark(h, "Hub")
              : LoadFailed(h, {
                  key: "failure",
                  props: {
                    message:
                      failure?._tag === "Denied"
                        ? "This session isn’t available."
                        : describeFailure(failure, "load this session"),
                    waiting: h.queries.outline.waiting || h.queries.conversation.waiting,
                  },
                  onEmit: () => Message.Retried(),
                }),
          ],
        });
      }

      const { session, prompts, tokens, cost, subagents, otherCopies, earlierCopies } = outline;

      const { matchedProject } = session;
      const places = loadedPlaces(projects) ?? noPlaces;
      const shown = shownView(route, session.started);
      const timed = isTimed(shown);
      const reading = shown === "conversation";
      const totals = loadedValue(h.queries.totals);
      const listedPrompts = listPrompts(outline, timed ? totals : null);

      const place = at ?? Math.max(timed ? 0 : (start ?? 0), prompts[0]?.ordinal ?? 0);

      const current =
        shown === "sessions" || shown === "saved"
          ? undefined
          : listedPrompts.findLast(({ ordinal }) => ordinal <= place);

      const own = ownPrompts(listedPrompts);
      const title = sessionTitle(session);
      const showDetails = !phone || details;
      const held = showDetails ? holdRows(h.props.held, listing(h), sessions) : null;

      const { order } = held?.listing ?? savedView(preferences);

      const listedSessions =
        showDetails && AsyncResult.isSuccess(sessions) && AsyncResult.isSuccess(day)
          ? arrangeRows(held, sessions.value, order, day.value).flatMap(({ items }) => items)
          : [];

      const latest = session.latest ?? id;

      const position = listedSessions.findIndex(
        (item) => item.session === latest || item.latest === latest,
      );

      const neighbour = (offset: -1 | 1, label: string) => {
        const item = position === -1 ? undefined : listedSessions[position + offset];

        return (
          item !== undefined &&
          h.a
            .key(label)
            .attrs({
              href: AppRoute.Session.href({
                params: { session: item.session },
                search: {
                  ...within,
                  ...placeOf(item, h.props.text),
                  ...(timed && { view: route.search.view }),
                },
              }),
              "aria-label": `${label}: ${sessionTitle(item)}`,
              title: label,
            })
            .class(
              phone
                ? "flex min-h-[44px] items-center gap-x-2 text-accent-text hover:underline @max-[17rem]:block @max-[17rem]:py-1"
                : pageTool,
            )
            .children(
              phone
                ? [
                    h.span.class("shrink-0 font-medium text-ink-muted").children(label),
                    h.span.attr("dir", "auto").class("block truncate").children(sessionTitle(item)),
                  ]
                : Icon(h, offset === -1 ? ChevronUp : ChevronDown),
            )
        );
      };

      const typedText = Redacted.value(text).trim();
      const isSettled = Redacted.value(settledText(h.queries.typed)).trim() === typedText;
      const hits = isSettled && AsyncResult.isSuccess(found) ? found.value : null;

      const atEvent = hits?.find(({ ordinal }) => ordinal === at);
      const separate = hits?.[0]?.length !== undefined;
      const offset = separate ? atEvent?.offset : (route.search.offset ?? atEvent?.offset);

      const target =
        at === undefined
          ? null
          : {
              ordinal: at,
              match:
                offset === undefined
                  ? null
                  : { offset, length: atEvent?.length ?? route.search.length },
            };

      const { current: currentMatch, previous, next } = matchesAround(hits ?? [], target);

      const openMatch = (match: Match | undefined) =>
        match &&
        Message.Opened({
          at: match.ordinal,
          match: { offset: match.offset, length: match.length ?? lengthOf(text) },
          keepFocus: true,
        });

      const step = (label: string, match: Match | undefined, icon: typeof ChevronUp) => {
        const onPress = openMatch(match);

        return Button(h, {
          size: "compact",
          className: "max-md:size-[44px] max-md:min-h-[44px] max-md:p-0",
          disabled: onPress === undefined,
          focusableWhenDisabled: true,
          ...(onPress !== undefined && { onPress }),
        })
          .attrs({ "aria-label": label, title: label })
          .children(Icon(h, icon));
      };

      const findFailure = failureOf(found);

      const describeSearch = () => {
        if (typedText === "") {
          return null;
        }

        if (!isSearchable(text)) {
          return `Type at least ${minSearchLength} characters`;
        }

        return findFailure === undefined
          ? describeMatches(h, hits?.length ?? null, currentMatch)
          : describeFailure(findFailure, "search this session");
      };

      const showSearch = !phone || searching;
      const floatingSearch = reading && !showSearch && own.length === 0;

      const find = () =>
        h.div
          .key("find")
          .on("keydown", ({ key, composing }) =>
            phone && searching && !composing && key === "Escape"
              ? Message.ClosedSearch()
              : undefined,
          )
          .attrs(
            showSearch
              ? { role: "search", "aria-label": "This session" }
              : {
                  role: "group",
                  "aria-label": own.length > 0 ? "Your prompts" : "Conversation tools",
                },
          )
          .class(
            floatingSearch
              ? "pointer-events-none sticky top-(--app-header-height) z-[1] ms-auto mb-3 flex min-h-12 w-fit items-center"
              : "flex flex-wrap items-center gap-2 max-md:@container max-md:gap-1 max-md:py-1 max-md:justify-end max-lg:sticky max-lg:top-(--app-header-height) max-lg:z-[1] max-lg:-mx-4 max-lg:-mt-2 max-lg:mb-3 max-lg:bg-canvas max-lg:px-4 md:max-lg:py-2 sm:max-lg:-mx-8 sm:max-lg:px-8 lg:min-w-0 lg:flex-1",
          )
          .children(
            showSearch &&
              SearchBox(h, {
                inputRef: searchRef,
                label: "Search this session",
                placeholder: "Search this session",
                value: Redacted.value(text),
                maxLength: maxSearchLength,
                className: "min-w-0 flex-1 max-md:basis-36 max-md:[&_input]:min-h-11 lg:max-w-64",
                onEscape: phone ? Message.ClosedSearch() : undefined,
                onSearch: (value) => Message.Searched({ text: Redacted.make(value) }),
                onClear: Message.ClearedSearch(),
                onEnter: ({ shift }) => openMatch(shift ? previous : next),
              }),
            isSearchable(text) && [
              step("Previous match", previous, ChevronUp),
              step("Next match", next, ChevronDown),
            ],
            !showSearch &&
              own.length > 0 && [
                h.span.class("me-auto font-medium @max-[15rem]:hidden").children("Your prompts"),
                PromptSteps(h, {
                  props: { prompts: own, current: current?.ordinal ?? null },
                  onEmit: {
                    Opened: ({ at: chosen }) =>
                      Message.Opened({ at: chosen, match: null, keepFocus: true }),
                  },
                }),
              ],
            !showSearch &&
              h.button
                .ref(searchButton)
                .attrs({
                  type: "button",
                  "aria-label": "Search this session",
                  title: "Search this session",
                  "aria-keyshortcuts": "/",
                })
                .class(
                  floatingSearch
                    ? pageTool + " pointer-events-auto shadow-md ring-1 ring-ink/20"
                    : pageTool,
                )
                .on("click", Message.RequestedSearch())
                .children(Icon(h, Search)),
            phone &&
              searching &&
              h.button
                .attrs({ type: "button", "aria-label": "Done searching" })
                .class(
                  "min-h-[44px] min-w-[44px] rounded-md px-1 font-medium text-accent-text hover:bg-surface-raised",
                )
                .on("click", Message.ClosedSearch())
                .children("Done"),
            h.p
              .key("status")
              .attr("role", "status")
              .class("text-[0.8125rem] text-ink-muted tabular-nums empty:sr-only")
              .children(describeSearch()),
            isSearchable(text) &&
              findFailure !== undefined &&
              findFailure?._tag !== "Denied" &&
              Button(h, { size: "compact", onPress: Message.Retried() })
                .key("retry")
                .children("Try again"),
          );

      const event = {
        owner,
        purges,
        session: id,
        text: separate ? noText : settledText(h.queries.typed),
        target,
      };

      const loaded = AsyncResult.isSuccess(conversation) ? conversation.value : null;
      const promptAt = new Map(listedPrompts.map((prompt) => [prompt.ordinal, prompt]));
      const earlier = prompts.findLast(({ ordinal }) => ordinal < (start ?? 0));

      const project = ProjectLabel(h, "project", projectOf(places, session.project));

      const facts = () => {
        const from = instant(session.startedAt);
        const until = instant(session.activeAt);

        const duration =
          from === null || until === null
            ? null
            : DateTime.toEpochMillis(until) - DateTime.toEpochMillis(from);

        return [
          from === null ? null : dateAndTime.format(DateTime.toEpochMillis(from)),
          duration === null || duration < 1000 ? null : `Lasted ${formatDuration(duration)}`,
          plural(prompts.length, "prompt"),
        ].filter((fact) => fact !== null);
      };

      const spending = () =>
        [
          otherCopies === 0 ? null : describeCopies(otherCopies),
          tokens === null
            ? "Token count unknown"
            : `${tokens.complete ? "" : "At least "}${compactNumber.format(tokens.known)} tokens`,
          cost === null
            ? null
            : describeCost(cost, {
                withSubagents: subagents > 0,
                withCopies: otherCopies > 0,
              }),
          matchedProject === null || matchedProject === session.project
            ? null
            : `Matched to ${projectOf(places, matchedProject).name}`,
        ].filter((fact) => fact !== null);

      const linkedProject =
        session.project !== null && places.projects.has(session.project) ? session.project : null;

      return ListPanelLayout(h, {
        heading: null,
        list: PromptsSidebar(h, {
          key: id,
          props: {
            owner,
            purges,
            route,
            current: current?.ordinal ?? null,
            back: { href: back, label: backLabel },
          },
          onEmit: {
            Opened: ({ at: chosen, keepFocus }) =>
              Message.Opened({ at: chosen, match: null, keepFocus }),
          },
        }),
        layout: "padded",
        panel: [
          h.header
            .key("header")
            .class(
              "@container -mt-5 -mr-4 -ml-4 border-b border-line bg-surface px-4 py-4 max-md:mb-3 max-md:py-2 sm:-mx-8 sm:-mt-6 sm:px-8",
            )
            .children(
              h.div
                .class(
                  `grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-1.5 max-md:gap-1 max-md:@max-[17rem]:grid-cols-1 ${session.threadLink === null ? "" : "md:grid-cols-[minmax(0,1fr)_auto_auto]"}`,
                )
                .children(
                  h.div.class("space-y-1.5").children(
                    outline.forkedFrom &&
                      originLink(
                        h,
                        outline.forkedFrom.session,
                        `Forked from ${sessionTitle(outline.forkedFrom)}`,
                        within,
                      ),
                    session.startedBy !== null &&
                      starterLine(h, session.startedBy, outline.startingPrompt, within),
                    h.h1
                      .ref(heading)
                      .attrs({ tabindex: "-1", autofocus: "", dir: "auto" })
                      .class(
                        "scroll-mt-32 text-lg leading-snug font-semibold wrap-anywhere",
                        !showDetails && "line-clamp-2",
                      )
                      .children(title),
                  ),
                  !phone && session.threadLink !== null && openInT3Code(h, session.threadLink),
                  h.div
                    .class("flex gap-1.5 md:row-span-2 max-md:items-center max-md:gap-1")
                    .children(
                      phone &&
                        h.button
                          .attrs({ type: "button", "aria-expanded": details ? "true" : "false" })
                          .class(
                            "flex min-h-11 items-center gap-1 rounded-md px-1 text-[0.8125rem] font-medium text-ink-muted hover:bg-surface-raised",
                          )
                          .on("click", Message.ToggledDetails())
                          .children("Details", Icon(h, ChevronDown, details ? "rotate-180" : "")),
                      !phone && neighbour(-1, "Previous session"),
                      !phone && neighbour(1, "Next session"),
                      SessionOptions(h, {
                        key: id,
                        props: {
                          owner,
                          purges,
                          id,
                          session,
                          otherCopies,
                          snapshot: AsyncResult.isSuccess(projects) ? projects.value : null,
                        },
                        onEmit: {
                          Moved: () => Message.Moved(),
                          Outdated: () => Message.Outdated(),
                          Deleted: () => Message.Deleted(),
                        },
                      }),
                    ),
                  h.div.class("space-y-1.5 max-md:col-span-full").children(
                    h.div
                      .class(
                        "flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.8125rem] text-ink-muted tabular-nums md:pointer-coarse:gap-y-3 max-md:gap-x-2 max-md:gap-y-0 max-md:wrap-anywhere",
                      )
                      .children(
                        linkedProject !== null
                          ? h.a
                              .attr(
                                "href",
                                AppRoute.Project.href({ params: { projectId: linkedProject } }),
                              )
                              .class(
                                "min-w-0 py-1 max-md:inline-flex max-md:min-h-11 max-md:items-center font-medium text-accent-text underline underline-offset-2 hover:decoration-2 pointer-coarse:py-1.5",
                              )
                              .children(project)
                          : project,
                        h.span
                          .key("providers")
                          .class("min-w-0")
                          .children(
                            providersOn(h, session, {
                              machine: MachineLabel(h, {
                                key: id,
                                id: session.machine,
                                name: machineName(places, session.machine),
                                machines: loadedValue(h.queries.icons) ?? [],
                              }),
                            }),
                          ),
                        phone && session.threadLink !== null && openInT3Code(h, session.threadLink),
                        showDetails && facts().map((fact) => h.span.key(fact).children(fact)),
                        showDetails &&
                          session.started > 0 &&
                          h.a
                            .key("started")
                            .attr(
                              "href",
                              AppRoute.Session.href({
                                params: route.params,
                                search: wholeSession(route.search),
                              }),
                            )
                            .class(
                              "py-1 font-medium text-accent-text hover:underline pointer-coarse:py-1.5 max-md:inline-flex max-md:min-h-[44px] max-md:items-center",
                            )
                            .children(`${plural(session.started, "session")} started`),
                        showDetails && spending().map((fact) => h.span.key(fact).children(fact)),
                        session.incomplete && incompleteNote(h),
                      ),
                    phone &&
                      details &&
                      h.div
                        .class("text-[0.8125rem] empty:hidden")
                        .children(neighbour(-1, "Previous session"), neighbour(1, "Next session")),
                    session.latest !== null && latestCopyLine(h, session.latest, within),
                    earlierCopies.length > 0 &&
                      earlierCopiesList(
                        h,
                        earlierCopies,
                        shown === "timeline" ? shown : undefined,
                        within,
                      ),
                  ),
                ),
            ),
          h.div
            .key("views")
            .class(
              "max-lg:contents lg:-mx-8 lg:-mt-2 lg:mb-3 lg:flex lg:items-center lg:gap-3 lg:px-8 lg:py-2 " +
                (reading ? "lg:sticky lg:top-(--app-header-height) lg:z-[1] lg:bg-canvas" : ""),
            )
            .children(
              SessionViewSwitch(h, route, {
                started: session.started,
                saves: outline.saves.length,
                onTimeline: (view) => Message.OpenedTimeline({ view }),
              }).class(
                "max-md:mb-3 md:max-lg:mb-5 max-md:[&_a]:min-h-11 max-md:[&_a]:px-1 max-md:[&_a]:whitespace-normal max-md:wrap-anywhere " +
                  (floatingSearch ? "float-start me-1" : ""),
              ),
              reading && find(),
            ),
          RefreshNotice(h, {
            subject: "this session",
            results: [h.queries.outline, h.queries.conversation, h.queries.totals, h.queries.found],
            onRetry: Message.Retried(),
          }),
          shown === "timeline" &&
            h.section
              .key("timeline")
              .attr("aria-label", "Timeline")
              .class("space-y-1")
              .children(
                h.h2
                  .ref(promptHeading)
                  .attrs({ tabindex: "-1", dir: "auto" })
                  .class("line-clamp-2 max-w-prose scroll-mt-32 font-semibold")
                  .children(current?.text ?? openingText(prompts)),
                SessionTimeline(h, {
                  key: String(current?.ordinal ?? 0),
                  props: {
                    owner,
                    purges,
                    route,
                    at: current?.ordinal ?? 0,
                    numbering: session.numbering ?? 0,
                    position: current?.number
                      ? `Prompt ${whole.format(current.number)} of ${whole.format(prompts.length)}`
                      : null,
                  },
                }),
              ),
          shown === "sessions" &&
            h.section
              .key("sessions")
              .attr("aria-label", "Timeline")
              .class("space-y-1")
              .children(
                h.h2
                  .ref(promptHeading)
                  .attr("tabindex", "-1")
                  .class("scroll-mt-32 font-semibold")
                  .children("Whole session"),
                StartedTimeline(h, {
                  key: id,
                  props: {
                    owner,
                    purges,
                    session: id,
                    tool: session.tool,
                    machine: session.machine,
                    within,
                  },
                }),
              ),
          shown === "saved" &&
            h.section
              .key("saved")
              .attr("aria-labelledby", "session-saves")
              .class("@container max-w-3xl space-y-2")
              .children(
                h.h2
                  .ref(promptHeading)
                  .attrs({ id: "session-saves", tabindex: "-1" })
                  .class("scroll-mt-32 font-semibold")
                  .children("Saved in this session"),
                sessionSaves(h, outline.saves, { session: id, within }),
              ),
          reading &&
            start !== null &&
            start > 0 &&
            Button(h, {
              onPress: Message.Opened({
                at: earlier?.ordinal ?? 0,
                match: null,
                keepFocus: false,
              }),
            })
              .key("earlier")
              .children(
                Icon(h, ChevronUp),
                earlier ? "Show the previous prompt" : "Show the start of the session",
              ),
          loaded === null
            ? reading && (opened ? paneLoadingMark(h, "Hub") : pageLoadingMark(h, "Hub"))
            : loaded.items.length === 0
              ? h.p
                  .key("empty")
                  .class("text-ink-muted")
                  .children("Nothing from this session has arrived yet.")
              : h.div
                  .key("conversation")
                  .class("space-y-5")
                  .children(
                    h.div
                      .key("events")
                      .class(
                        "max-w-3xl space-y-10 [&_:is(button,input,[tabindex])]:scroll-mt-32 max-md:[&_mark]:scroll-mt-48 max-md:[&_mark]:scroll-mb-6",
                      )
                      .children(
                        sessionTurns(loaded.items).map((turn) =>
                          conversationTurn(h, turn, event, {
                            tool: session.tool,
                            starter: session.startedBy?.session ?? null,
                            sent: promptAt.get(turn.start),
                            within,
                            record:
                              linkedProject === null
                                ? null
                                : (ordinal) =>
                                    Message.StartedRecording({
                                      project: linkedProject,
                                      message: {
                                        session: id,
                                        ordinal,
                                        numbering: session.numbering ?? 0,
                                      },
                                    }),
                          }),
                        ),
                      ),
                    showMoreEvents(h, loaded.more),
                  ),
          recording !== null &&
            RecordForm(h, {
              key: "record",
              props: {
                owner,
                projectId: recording.project,
                message: recording.message,
                editing: null,
                latest: null,
              },
              onEmit: {
                Closed: () => Message.StoppedRecording(),
                Confirmed: () => Message.StoppedRecording(),
                Saved: Message.Recorded,
              },
            }),
        ],
      });
    },
  })
  .pipe(
    Component.provide([
      LiveProjects.layer,
      Today.layer,
      TypedText.layer,
      ListSessions.layer,
      ReadOutline.layer,
      ReadConversation.layer,
      ReadPromptTotals.layer,
      FindInSession.layer,
    ]),
  );
