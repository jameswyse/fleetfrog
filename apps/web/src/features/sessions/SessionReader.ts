import { DateTime, Effect, Equal, Redacted, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";
import { ArrowLeft, ChevronDown, ChevronUp, CornerLeftUp } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { isNextRefused, keepLoaded, keepLoadedPages, loadedValue } from "#/rpc/keepLoaded.ts";
import { agentNames } from "#/ui/agentNames.ts";
import { backToList } from "#/ui/backToList.ts";
import { Button, Spinner } from "#/ui/Button.ts";
import { dateAndTime } from "#/ui/dateFormats.ts";
import { focusNewRows } from "#/ui/focusNewRows.ts";
import { formatDuration } from "#/ui/formatDuration.ts";
import { Icon } from "#/ui/Icon.ts";
import { ListPanelLayout } from "#/ui/ListPanelLayout.ts";
import { pageLoadingMark, paneLoadingMark } from "#/ui/Loading.ts";
import { plural } from "#/ui/plural.ts";
import { RefreshNotice } from "#/ui/RefreshNotice.ts";
import { SearchBox } from "#/ui/SearchBox.ts";
import { sidebarList } from "#/ui/sidebarList.ts";
import { Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { Count } from "@fleetfrog/protocol/domain/count";
import {
  maxSearchLength,
  minSearchLength,
  mostSessionMatches,
  SessionCost,
} from "@fleetfrog/protocol/domain/history";

import { revealCurrent } from "../overview/OverviewSidebar.ts";
import { CurrentPreferences } from "../preferences/PreferencesService.ts";
import { openedFrom } from "../projects/openedFrom.ts";
import { sessionsTab } from "../projects/OpenProjectList.ts";
import { LiveProjects } from "../projects/projectCommands.ts";
import { compactNumber, describeCost } from "../usage/usageLabels.ts";
import { conversationEvent, conversationEvents, conversationTurn } from "./conversation.ts";
import { movedPlace, numbered } from "./eventPlace.ts";
import { providersOn } from "./otherProviders.ts";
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
import { describeCopies, SessionOptions } from "./SessionOptions.ts";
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
import { incompleteNote, placeOf, projectLabel } from "./sessionRow.ts";
import { arrangeRows, HeldRows, holdRows } from "./sessionRows.ts";
import { instant, machineName, projectOf, sessionTitle, starterText } from "./sessionsView.ts";
import { anchorOf, sessionTurns, startFor } from "./sessionTurns.ts";
import { SessionView, SessionViewSwitch, viewOf } from "./SessionViewSwitch.ts";
import { SessionTimeline } from "./timeline/SessionTimeline.ts";
import { StartedTimeline } from "./timeline/StartedTimeline.ts";
import { describePromptTotal } from "./timeline/timelineLabels.ts";

import type { Query } from "effect/ui";

import type { ClientError } from "#/rpc/OwnerClient.ts";
import type {
  ConversationPage,
  PromptTotals,
  SessionMatches,
  SessionOutline,
  StartedBy,
} from "@fleetfrog/protocol/domain/history";

import type { OpenedFrom } from "../projects/openedFrom.ts";

const SessionRoute = AppRoute.subset(["Session"]);
type SessionRoute = typeof SessionRoute.Type;

const KnownOutline = Schema.Struct({
  events: Count,
  eventsWithSubagents: Count,
  activityVersion: Schema.String,
  counted: Schema.Boolean,
  cost: Schema.NullOr(SessionCost),
});

const Message = UiSchema.TaggedEnum({
  Outlined: KnownOutline.fields,
  ReadOn: {},
  Loaded: { refused: Schema.Boolean },
  Opened: { at: Count, match: Schema.NullOr(FoundText), keepFocus: Schema.Boolean },
  Searched: { text: SearchText },
  RequestedSearch: {},
  ClearedSearch: {},
  ChangedPlace: { from: SessionView },
  RequestedMore: {},
  ToggledPrompts: {},
  Retried: {},
  Moved: {},
  Outdated: {},
  Deleted: {},
});
type Message = typeof Message.Type;

const whole = new Intl.NumberFormat();

function numberWidth(largest: number) {
  if (largest < 100) {
    return "w-5";
  }

  return largest < 1000 ? "w-[3ch]" : largest < 10_000 ? "w-[5ch]" : "w-[6ch]";
}

const heading = Html.ref("Session title", "h1");
const focusHeading = HtmlCommand.focus(heading, () => Component.noop);

function show(ordinal: number, { keepFocus }: { readonly keepFocus: boolean }) {
  const event = conversationEvent.at(ordinal);
  const scroll = HtmlCommand.scrollIntoView(event, () => Component.noop, { block: "start" });

  return keepFocus
    ? [scroll]
    : [scroll, HtmlCommand.focus(event, () => Component.noop, { preventScroll: true })];
}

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

function promptTotal(total: PromptTotals[number] | undefined) {
  return total === undefined ? null : describePromptTotal(total);
}

const pageTool =
  "grid size-9 shrink-0 place-items-center rounded-md border border-line bg-surface hover:bg-surface-raised";

function starterLine<M>(h: Html.H<M>, startedBy: StartedBy, search: OpenedFrom) {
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

  return h.a
    .attr("href", AppRoute.Session.href({ params: { session }, search }))
    .class(
      "flex w-fit max-w-full items-center gap-1.5 text-[0.8125rem] font-medium text-accent-text hover:underline",
    )
    .children(
      Icon(h, CornerLeftUp, "size-3.5 shrink-0 rtl:-scale-x-100"),
      h.span.attr("dir", "auto").class("truncate").children(starterText(startedBy)),
    );
}

function latestCopyLine<M>(
  h: Html.H<M>,
  latest: NonNullable<SessionOutline["session"]["latest"]>,
  search: OpenedFrom,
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
  search: OpenedFrom,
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

const listRoute = ({
  route,
  overview,
}: {
  readonly route: SessionRoute;
  readonly overview: Extract<AppRoute, { _tag: "Sessions" }>;
}) =>
  route.search.project === undefined
    ? overview
    : sessionsTab(route.search.project, overview.search);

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
    Parameters<typeof listRoute>[0];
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
    text: SearchText,
    held: Schema.NullOr(HeldRows),
  }),
  model: Schema.Struct({
    start: Schema.NullOr(Count),
    known: Schema.NullOr(KnownOutline),
    locating: Schema.Boolean,
    keepFocus: Schema.Boolean,
    listed: Schema.Boolean,
    refused: Schema.Boolean,
    opened: Schema.Boolean,
    notice: Schema.String,
    text: SearchText,
  }),
  message: Message,
  queries: {
    projects: { query: LiveProjects, args: ({ props }) => ({ owner: props.owner }) },
    day: { query: Today, args: () => ({}) },
    preferences: { query: CurrentPreferences, args: () => ({}) },
    sessions: {
      query: ListSessions,
      args: listing,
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
        purges === null || viewOf(route) === "conversation"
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
      start: props.route.search.at === undefined ? 0 : null,
      known: null,
      locating: props.route.search.at !== undefined && viewOf(props.route) === "conversation",
      keepFocus: false,
      listed: false,
      refused: false,
      opened: viewOf(props.route) !== "conversation",
      notice: "",
      text: props.text,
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
          return at === undefined ? next.run(focusHeading) : next;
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
      ChangedPlace: ($, { from }) => {
        const { route } = $.props;
        const { at } = route.search;
        const view = viewOf(route);
        const changedView = view !== from;

        if (view !== "conversation") {
          const next = $.evolve({ locating: false });
          const chosePrompt = !changedView || (from === "sessions" && $.model.locating);

          return chosePrompt && view === "timeline" ? next.run(focusPrompt) : next;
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
        const next = $.evolve({ listed: false, keepFocus });
        const { numbering } = loadedValue($.queries.outline)?.session ?? {};

        const patch = {
          at,
          numbering: numbering || undefined,
          ...(match ?? noMatch),
          step: undefined,
          subagent: undefined,
        };

        const open = (changes: typeof patch & { readonly view?: "timeline" }) =>
          Router.patchSearch(AppRoute, route, changes, {
            history: keepFocus ? "replace" : "push",
          }).pipe(Command.asNoop);

        if (viewOf(route) === "sessions") {
          return next.evolve({ locating: true }).run(open({ ...patch, view: "timeline" }));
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
      Searched: ($, { text }) => $.evolve({ text }).run(...leavePlace($.props.route, text)),
      RequestedSearch: ($) =>
        $.run(focusSearch).run(HtmlCommand.select(searchRef, () => Component.noop)),
      ClearedSearch: ($) =>
        $.evolve({ text: noText }).run(focusSearch, ...leavePlace($.props.route, noText)),
      RequestedMore: ($) => $.loadMore("conversation"),
      ToggledPrompts: ($) => $.evolve({ listed: !$.model.listed }),
      Retried: ($) => $.run(refreshReader.make({})),
      Moved: ($) =>
        $.evolve({ notice: "Session moved with its token counts." }).run(
          refreshReader.make({}),
          refreshSessions.make({}),
        ),
      Outdated: ($) => $.run(refreshReader.make({}), refreshSessions.make({})),
      Deleted: ($) =>
        $.run(
          Router.replace(AppRoute, listRoute($.props)).pipe(Command.asNoop),
          refreshSessions.make({}),
        ),
    },
    subscriptions: ({ props }) => [
      viewOf(props.route) === "conversation" &&
        HtmlSubscription.shortcuts([{ key: "/", message: Message.RequestedSearch() }]),
    ],
    view: (h, { start, listed, refused, opened, notice, text }) => {
      const { owner, purges, route, overview } = h.props;
      const { sessions, projects, preferences, day } = h.queries;
      const outlined = keepLoaded(h.queries.outline);
      const conversation = keepLoadedPages(h.queries.conversation, ({ next }) => next !== null);
      const found = keepLoaded(h.queries.found);
      const id = route.params.session;
      const { at } = route.search;
      const within = openedFrom(route.search.project);
      const back = AppRoute.print(listRoute({ route, overview }));
      const backLabel = route.search.project === undefined ? "All sessions" : "Back to project";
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
              ? pageLoadingMark(h)
              : h.div
                  .key("failure")
                  .class("space-y-3")
                  .children(
                    h.p
                      .attr("role", "alert")
                      .children(
                        failure?._tag === "Denied"
                          ? "This session isn’t available. It may have been deleted, or it belongs to another account."
                          : describeFailure(failure, "load this session"),
                      ),
                    Button(h, { onPress: Message.Retried() }).children("Try again"),
                  ),
          ],
        });
      }

      const { session, prompts, tokens, cost, subagents, otherCopies, earlierCopies } = outline;

      const { matchedProject } = session;
      const places = loadedPlaces(projects) ?? noPlaces;
      const agent = agentNames[session.tool];
      const shown = viewOf(route);
      const timed = shown !== "conversation";
      const totals = loadedValue(h.queries.totals);
      const total = new Map(totals?.map((prompt) => [prompt.ordinal, prompt]));

      const opening = prompts.length === 0 ? "No prompt recorded" : "Before the first prompt";

      const listedPrompts = [
        ...(total.has(0) && prompts[0]?.ordinal !== 0
          ? [{ ordinal: 0, number: null, text: opening }]
          : []),
        ...prompts.map((prompt, index) => ({ ...prompt, number: index + 1 })),
      ];

      const place = at ?? (timed ? prompts[0]?.ordinal : start) ?? 0;

      const current =
        shown === "sessions"
          ? undefined
          : listedPrompts.findLast(({ ordinal }) => ordinal <= place);

      const title = sessionTitle(session);
      const from = instant(session.startedAt);
      const until = instant(session.activeAt);

      const duration =
        from === null || until === null
          ? null
          : DateTime.toEpochMillis(until) - DateTime.toEpochMillis(from);

      const held = holdRows(h.props.held, listing(h), sessions);

      const { order } = held?.listing ?? savedView(preferences);

      const listedSessions =
        AsyncResult.isSuccess(sessions) && AsyncResult.isSuccess(day)
          ? arrangeRows(held, sessions.value, order, day.value).sections.flatMap(
              ({ items }) => items,
            )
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
                  ...(shown !== "conversation" && { view: shown }),
                },
              }),
              "aria-label": `${label}: ${sessionTitle(item)}`,
              title: label,
            })
            .class(pageTool)
            .children(Icon(h, offset === -1 ? ChevronUp : ChevronDown))
        );
      };

      const typedText = Redacted.value(text).trim();
      const isSettled = Redacted.value(settledText(h.queries.typed)).trim() === typedText;
      const hits = isSettled && AsyncResult.isSuccess(found) ? found.value : null;

      const { offset = hits?.find(({ ordinal }) => ordinal === at)?.offset } = route.search;

      const target =
        at === undefined
          ? null
          : {
              ordinal: at,
              match: offset === undefined ? null : { offset, length: route.search.length },
            };

      const { current: currentMatch, previous, next } = matchesAround(hits ?? [], target);

      const openMatch = (match: Match | undefined) =>
        match &&
        Message.Opened({
          at: match.ordinal,
          match: { offset: match.offset, length: lengthOf(text) },
          keepFocus: true,
        });

      const step = (label: string, match: Match | undefined, icon: typeof ChevronUp) => {
        const onPress = openMatch(match);

        return Button(h, {
          size: "compact",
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

      const find = () =>
        h.div
          .key("find")
          .attrs({ role: "search", "aria-label": "This session" })
          .class(
            "flex flex-wrap items-center gap-2 max-lg:sticky max-lg:top-(--app-header-height) max-lg:z-[1] max-lg:-mx-4 max-lg:-mt-2 max-lg:mb-3 max-lg:bg-canvas max-lg:px-4 max-lg:py-2 sm:max-lg:-mx-8 sm:max-lg:px-8 lg:min-w-0 lg:flex-1",
          )
          .children(
            SearchBox(h, {
              inputRef: searchRef,
              label: "Search this session",
              placeholder: "Search this session",
              value: Redacted.value(text),
              maxLength: maxSearchLength,
              className: "min-w-0 flex-1 lg:max-w-64",
              onSearch: (value) => Message.Searched({ text: Redacted.make(value) }),
              onClear: Message.ClearedSearch(),
              onEnter: ({ shift }) => openMatch(shift ? previous : next),
            }),
            isSearchable(text) && [
              step("Previous match", previous, ChevronUp),
              step("Next match", next, ChevronDown),
            ],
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

      const event = { owner, purges, session: id, text: settledText(h.queries.typed), target };
      const loaded = AsyncResult.isSuccess(conversation) ? conversation.value : null;
      const earlier = prompts.findLast(({ ordinal }) => ordinal < (start ?? 0));

      const project = projectLabel(h, "project", projectOf(places, session.project));

      const facts = [
        from === null ? null : dateAndTime.format(DateTime.toEpochMillis(from)),
        duration === null || duration < 1000 ? null : `Lasted ${formatDuration(duration)}`,
        plural(prompts.length, "prompt"),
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

      return ListPanelLayout(h, {
        heading: null,
        list: h.nav.attr("aria-label", "Prompts").children(
          h.div.class(sidebarList.toolbar).children(
            backLink,
            h.h2
              .class("min-w-0 flex-1 px-1 font-semibold")
              .children(
                "Prompts ",
                h.span
                  .class("font-normal text-ink-muted tabular-nums")
                  .children(whole.format(prompts.length)),
              ),
            h.button
              .attrs({
                type: "button",
                "aria-label": "Prompt list",
                "aria-expanded": listed ? "true" : "false",
              })
              .on("click", Message.ToggledPrompts())
              .class(
                "grid size-9 shrink-0 place-items-center rounded-md text-ink-muted hover:bg-surface-raised hover:text-ink md:hidden",
              )
              .children(Icon(h, ChevronDown, "size-4.5 " + (listed ? "rotate-180" : ""))),
          ),
          h.div
            .class(
              "relative max-h-[min(18rem,50dvh)] md:max-h-[calc(100dvh-var(--app-header-height)-3.25rem)] " +
                sidebarList.scroller +
                (listed ? "" : " max-md:hidden"),
            )
            .onMount(
              revealCurrent({
                current: String(current?.ordinal ?? ""),
                loaded: true,
                listed,
                searching: false,
                detailed: timed,
              }),
            )
            .children(
              listedPrompts.length === 0
                ? h.p.class("px-4 py-6 text-ink-muted").children("No prompts recorded.")
                : h.ol.class(sidebarList.ungrouped + " " + sidebarList.rows).children(
                    listedPrompts.map(({ ordinal, number, text: prompt }) =>
                      h.li.key(String(ordinal)).children(
                        h.button
                          .attrs({
                            type: "button",
                            "aria-current": ordinal === current?.ordinal ? "true" : undefined,
                          })
                          .on(
                            "click",
                            Message.Opened({ at: ordinal, match: null, keepFocus: false }),
                          )
                          .class(
                            sidebarList.row(ordinal === current?.ordinal) + " flex gap-2.5 py-2",
                          )
                          .children(
                            h.span
                              .class(
                                "shrink-0 text-end text-xs leading-5 whitespace-nowrap text-ink-muted tabular-nums " +
                                  numberWidth(prompts.length),
                              )
                              .children(number === null ? "" : whole.format(number)),
                            h.span
                              .class("min-w-0 flex-1")
                              .children(
                                h.span
                                  .attr("dir", "auto")
                                  .class("line-clamp-2")
                                  .children(prompt.trim()),
                                " ",
                                timed &&
                                  h.span
                                    .class(
                                      "mt-0.5 block min-h-4 text-xs leading-4 text-ink-muted tabular-nums",
                                    )
                                    .children(promptTotal(total.get(ordinal))),
                              ),
                          ),
                      ),
                    ),
                  ),
            ),
        ),
        layout: "padded",
        panel: [
          h.header
            .key("header")
            .class(
              "-mt-5 -mr-4 -ml-4 border-b border-line bg-surface px-4 py-4 sm:-mx-8 sm:-mt-6 sm:px-8",
            )
            .children(
              h.div
                .class("grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-1.5")
                .children(
                  h.div
                    .class("space-y-1.5")
                    .children(
                      session.startedBy !== null && starterLine(h, session.startedBy, within),
                      h.h1
                        .ref(heading)
                        .attrs({ tabindex: "-1", autofocus: "", dir: "auto" })
                        .class("scroll-mt-32 text-lg leading-snug font-semibold")
                        .children(title),
                    ),
                  h.div.class("flex gap-1.5 sm:row-span-2").children(
                    neighbour(-1, "Previous session"),
                    neighbour(1, "Next session"),
                    SessionOptions(h, {
                      key: id,
                      props: {
                        owner,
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
                  h.div.class("space-y-1.5 max-sm:col-span-2").children(
                    h.div
                      .class(
                        "flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.8125rem] text-ink-muted tabular-nums",
                      )
                      .children(
                        session.project !== null && places.projects.has(session.project)
                          ? h.a
                              .attr(
                                "href",
                                AppRoute.Project.href({ params: { projectId: session.project } }),
                              )
                              .class(
                                "-my-1 min-w-0 py-1 font-medium text-accent-text underline underline-offset-2 hover:decoration-2",
                              )
                              .children(project)
                          : project,
                        h.span.key("providers").children(
                          providersOn(h, session, {
                            machine: machineName(places, session.machine),
                          }),
                        ),
                        facts.map((fact) => h.span.key(fact).children(fact)),
                        session.incomplete && incompleteNote(h),
                      ),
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
          h.p
            .key("notice")
            .attr("role", "status")
            .class("text-ink-muted empty:sr-only")
            .children(notice),
          h.div
            .key("views")
            .class(
              "max-lg:contents lg:-mx-8 lg:-mt-2 lg:mb-3 lg:flex lg:items-center lg:gap-3 lg:px-8 lg:py-2 " +
                (timed ? "" : "lg:sticky lg:top-(--app-header-height) lg:z-[1] lg:bg-canvas"),
            )
            .children(
              SessionViewSwitch(h, route, { started: session.started }).class("max-lg:mb-5"),
              !timed && find(),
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
                  .children(current?.text ?? opening),
                session.latest !== null &&
                  h.p
                    .key("copies")
                    .class("text-[0.8125rem] text-ink-muted")
                    .children("Tokens and costs by prompt count what this copy used."),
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
              .attr("aria-label", "Sessions started here")
              .children(
                StartedTimeline(h, {
                  key: id,
                  props: {
                    owner,
                    purges,
                    session: id,
                    tool: session.tool,
                    machine: session.machine,
                    project: route.search.project ?? null,
                  },
                }),
              ),
          !timed &&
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
            ? !timed && (opened ? paneLoadingMark(h) : pageLoadingMark(h))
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
                      .class("max-w-3xl space-y-10 [&_:is(button,input,[tabindex])]:scroll-mt-32")
                      .children(
                        sessionTurns(loaded.items).map((turn) =>
                          conversationTurn(h, turn, event, agent),
                        ),
                      ),
                    showMoreEvents(h, loaded.more),
                  ),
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
