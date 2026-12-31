import { Equal, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ChevronRight } from "lucide";

import { MachineIcons } from "#/rpc/Hub.ts";
import { isNextRefused, keepLoadedPages, loadedValue } from "#/rpc/keepLoaded.ts";
import { Button, Spinner } from "#/ui/Button.ts";
import {
  changedMenu,
  ContextMenu,
  ContextMenuChange,
  OpenContextMenu,
  type MenuArea,
} from "#/ui/ContextMenu.ts";
import { focusNewRows, rowControls } from "#/ui/focusNewRows.ts";
import { Icon } from "#/ui/Icon.ts";
import { LineLoading } from "#/ui/Loading.ts";
import { plural } from "#/ui/plural.ts";
import { Count } from "@fleetfrog/protocol/domain/count";
import { ProjectId, SessionId } from "@fleetfrog/protocol/domain/history";
import { SessionsView } from "@fleetfrog/protocol/domain/preferences";

import { LiveProjects } from "../projects/projectCommands.ts";
import { describeFailure, failureOf } from "./sessionFailure.ts";
import { loadedPlaces, noText } from "./sessionList.ts";
import { sessionMenu, SessionRequest } from "./sessionMenu.ts";
import {
  isSearchable,
  ListStarted,
  refreshSessions,
  SessionFilter,
  Today,
} from "./sessionQueries.ts";
import { nestingAt, sessionHref, sessionLink } from "./sessionRow.ts";
import { holdPositions, keptRows, narrowRows, Positions } from "./sessionRows.ts";
import { sessionTitle } from "./sessionsView.ts";

import type { View } from "effect/ui";

import type { Hub } from "#/rpc/Hub.ts";
import type { OwnerClient } from "#/rpc/OwnerClient.ts";
import type { ListedSession } from "@fleetfrog/protocol/domain/history";

const mostPerPage = 50;

const Emitted = {
  Toggled: { session: SessionId },
  Requested: { request: SessionRequest },
};

const Events = UiSchema.TaggedEnum(Emitted);

const Message = UiSchema.TaggedEnum({
  ...Emitted,
  ChangedActions: { change: ContextMenuChange },
  RequestedMore: {},
  Refused: {},
  Read: {},
  Released: {},
  Retried: {},
});
type Message = typeof Message.Type;

export const OpenedSessions = Schema.Array(SessionId);

export function toggleOpened(opened: typeof OpenedSessions.Type, session: typeof SessionId.Type) {
  return opened.includes(session) ? opened.filter((id) => id !== session) : [...opened, session];
}

const StartedSessions = Html.component({
  name: "StartedSessions",
  props: Schema.Struct({
    owner: Schema.String,
    session: SessionId,
    reading: Schema.Boolean,
    purges: Count,
    expected: Count,
    filter: SessionFilter,
    view: SessionsView,
    phone: Schema.Boolean,
    depth: Count,
    date: Schema.NullOr(Schema.String),
    opened: OpenedSessions,
    project: Schema.NullOr(ProjectId),
  }),
  model: Schema.Struct({
    actions: Schema.NullOr(OpenContextMenu),
    held: Schema.NullOr(Positions),
  }),
  message: Message,
  events: Events,
  queries: {
    projects: { query: LiveProjects, args: ({ props }) => ({ owner: props.owner }) },
    icons: { query: MachineIcons, args: () => ({}) },
    day: { query: Today, args: () => ({}) },
    started: {
      query: ListStarted,
      args: ({ props: { owner, session, filter } }) => ({ owner, session, filter }),
      onChange: (result) =>
        AsyncResult.isSuccess(result) && isNextRefused(result.value)
          ? Message.Refused()
          : AsyncResult.isSuccess(result) && !result.waiting
            ? Message.Read()
            : undefined,
    },
  },
})
  .make({
    init: () => ({ actions: null, held: null }),
    onPropsChange: ({ reading, filter, purges }, previous) =>
      purges !== previous.purges || !Equal.equals(filter, previous.filter)
        ? Message.Released()
        : previous.reading !== reading
          ? Message.Read()
          : undefined,
    update: {
      Toggled: ($, { session }) => $.emit(Events.Toggled({ session })),
      Requested: ($, { request }) =>
        $.evolve({ actions: null }).emit(Events.Requested({ request })),
      ChangedActions: ($, { change }) => $.evolve({ actions: changedMenu(change) }),
      RequestedMore: ($) => $.loadMore("started"),
      Refused: ($) => $.reset("started"),
      Released: ($) => $.evolve({ held: null, actions: null }),
      Read: ($) => {
        const started = $.queries.started;

        if (!AsyncResult.isSuccess(started)) {
          return $.model;
        }

        const { actions } = $.model;
        const previous = $.props.reading || actions !== null ? $.model.held : null;
        const held = holdPositions(previous, started.value, "started");

        return $.evolve({
          held,
          actions:
            actions && held.sessions.some(({ session }) => session === actions.target)
              ? actions
              : null,
        });
      },
      Retried: ($) => $.run(refreshSessions.make({})),
    },
    view: (h, { actions, held }) => {
      const { session, expected, depth, project } = h.props;
      const started = keepLoadedPages(h.queries.started, ({ before }) => before !== null);
      const places = loadedPlaces(h.queries.projects);
      const day = AsyncResult.isSuccess(h.queries.day) ? h.queries.day.value : null;
      const failure = failureOf(started);
      const list = AsyncResult.isSuccess(started) ? started.value : null;
      const loaded = list !== null && places !== null && day !== null;
      const more = list?.more ?? { _tag: "End" as const };
      const indent = "ps-4 @min-[68rem]:ps-6 ";

      const row =
        "flex min-h-(--nested-row) max-md:flex-wrap items-center gap-3 text-[0.8125rem] text-ink-muted ";

      const items =
        list && (h.props.reading || actions !== null) && held !== null
          ? keptRows(held.sessions, list, "started").map(({ item }) => item)
          : (list?.items ?? []);

      const rows = (area: MenuArea<Message>) =>
        loaded
          ? narrowRows(items, h.props.filter).map((item) =>
              // oxlint-disable-next-line eslint/no-use-before-define -- A session and the list beneath it draw each other.
              sessionBranch(h, item, {
                ...h.props,
                places,
                icons: loadedValue(h.queries.icons) ?? [],
                zone: day.zone,
                text: noText,
                menu: { area },
                onToggle: (id) => Message.Toggled({ session: id }),
                onRequest: (request) => Message.Requested({ request }),
              }),
            )
          : Array.from({ length: Math.min(expected, mostPerPage + 1) }, (_, index) =>
              h.li
                .key(`loading-${index}`)
                .class(indent + "min-h-(--nested-row)")
                .children(
                  index === 0 &&
                    h.div.class(row + nestingAt(depth).row).children(
                      failure === undefined
                        ? h.p.attr("role", "status").children(LineLoading(h, "Loading sessions…"))
                        : [
                            h.p.attr("role", "alert").children("Couldn’t load sessions."),
                            Button(h, {
                              className: "max-md:min-h-11",
                              size: "compact",
                              onPress: Message.Retried(),
                            }).children("Try again"),
                          ],
                    ),
                ),
            );

      const listed = (area: MenuArea<Message>) =>
        h.ul
          .attrs({
            id: `started-${session}`,
            "aria-busy": started.waiting ? "true" : undefined,
          })
          .class(
            "[--nested-row:3.25rem] @machines:[--nested-row:2.25rem] " +
              (depth === 1 ? "pb-1.5" : ""),
          )
          .children(
            rows(area),
            loaded &&
              more._tag !== "End" &&
              h.li
                .key("more")
                .onMount(focusNewRows({ rows: rowControls }))
                .class(indent)
                .children(
                  h.div.class(row + nestingAt(depth).row).children(
                    Button(h, {
                      className: "max-md:min-h-11",
                      size: "compact",
                      disabled: more._tag === "Loading",
                      focusableWhenDisabled: true,
                      onPress: Message.RequestedMore(),
                    }).children(
                      more._tag === "Loading" && Spinner(h),
                      more._tag === "Failed" ? "Try again" : "Show more sessions",
                    ),
                    more._tag === "Failed"
                      ? h.p
                          .attr("role", "alert")
                          .class("text-danger")
                          .children(describeFailure(more.error, "load more sessions"))
                      : h.span
                          .class("tabular-nums")
                          .children(
                            `${list.items.length} of ${Math.max(expected, list.items.length)}`,
                          ),
                  ),
                ),
          );

      const target = items.find((item) => item.session === actions?.target);

      return ContextMenu(h, {
        key: `started-${session}`,
        label: "Actions for " + (target === undefined ? "session" : sessionTitle(target)),
        open: actions,
        sections:
          target === undefined
            ? []
            : sessionMenu(h, target, {
                href: sessionHref(target, noText, project),
                snapshot: loadedValue(h.queries.projects),
                send: (request) => Message.Requested({ request }),
              }),
        onChange: (change) => Message.ChangedActions({ change }),
        view: listed,
      });
    },
  })
  .pipe(Component.provide([LiveProjects.layer, Today.layer, ListStarted.layer]));

interface Branch<M> extends Omit<Parameters<typeof sessionLink<M>>[2], "depth"> {
  readonly owner: string;
  readonly reading: boolean;
  readonly purges: number;
  readonly filter: SessionFilter;
  readonly depth: number;
  readonly opened: typeof OpenedSessions.Type;
  readonly onToggle: (session: typeof SessionId.Type) => M;
  readonly onRequest: (request: SessionRequest) => M;
}

export function sessionBranch<M>(
  h: Html.H<M>,
  item: ListedSession,
  branch: Branch<M>,
): View.Content<M, Hub | MachineIcons | OwnerClient> {
  const { owner, filter, text, view, depth, date, opened, project, menu } = branch;
  const { onToggle, onRequest } = branch;
  const { session, conversation, started } = item;
  const listId = `started-${conversation}`;
  const nests = view.nested && started > 0 && !isSearchable(text);
  const expanded = nests && opened.includes(conversation);

  return h.li
    .key(conversation)
    .attr("data-row-key", conversation)
    .children(
      menu
        .area(session)
        .class(
          "relative has-[>button:is(:hover,:focus-visible)]:[&>a]:bg-row-hover forced-colors:has-[>button:is(:hover,:focus-visible)]:[&>a]:outline-1",
        )
        .children(
          nests &&
            h.button
              .key("toggle")
              .attrs({
                type: "button",
                "aria-expanded": expanded ? "true" : "false",
                "aria-controls": expanded ? listId : undefined,
                "aria-label": `${plural(started, "session")} beneath ${sessionTitle(item)}`,
              })
              .on("click", onToggle(conversation))
              .class(
                "absolute inset-y-0 z-[1] flex w-11 items-center ps-4 text-ink-muted max-xs:relative max-xs:h-11 max-xs:ps-3 hover:text-ink focus-visible:-outline-offset-2 @min-[68rem]:w-13 @min-[68rem]:ps-6 " +
                  nestingAt(depth).toggle,
              )
              .children(
                Icon(h, ChevronRight, "size-4.5 " + (expanded ? "rotate-90" : "rtl:-scale-x-100")),
              ),
          sessionLink(h, item, branch),
        ),
      expanded &&
        StartedSessions(h, {
          key: conversation,
          props: {
            owner,
            session: conversation,
            reading: branch.reading,
            purges: branch.purges,
            expected: started,
            filter,
            view,
            phone: branch.phone,
            depth: depth + 1,
            date,
            opened,
            project,
          },
          onEmit: {
            Toggled: (event) => onToggle(event.session),
            Requested: ({ request }) => onRequest(request),
          },
        }),
    );
}
