import { Equal, Option, Redacted, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component } from "effect/ui";
import { Html } from "effect/ui/html";

import { ClientEditor } from "./ClientEditor.ts";
import {
  Message,
  Model,
  initial,
  heading,
  focusHeading,
  focusPart,
  focusTool,
  Sources,
  Projects,
  Usage,
  refreshUsage,
  ClientGrants,
  Deletions,
  Results,
  Timeline,
  SaveHistory,
  ReadReceipts,
  download,
} from "./historyModel.ts";
import {
  eventPage,
  historyPlace,
  HistoryRoute,
  showHistory,
  startingPlace,
  type HistoryPlace,
} from "./historyPlace.ts";
import { confirmation, management, clientAccess, deletionReceipts } from "./management.ts";
import { action, resultCount, searchForm, searchResults, timeline, totals } from "./reader.ts";

import type { ClientError } from "#/rpc/OwnerClient.ts";
import type { SessionOrSourceChange } from "@fleetfrog/protocol/dashboard/history";

import type { Search } from "./historyModel.ts";

function denied(model: Model): Model {
  return { ...initial, revision: model.revision + 1, error: "Denied" };
}

function chosenProject({ picked }: Model, { listed }: HistoryPlace) {
  return picked?.listed === listed ? picked.project : (listed ?? "");
}

function showsChange(change: SessionOrSourceChange, { sources, request }: HistoryPlace) {
  return "session" in change ? request?.session === change.session : sources;
}

function currentSearch({ submitted }: Model, { listed }: HistoryPlace): Search | null {
  if (listed === null) {
    return null;
  }

  return submitted?.project === listed
    ? submitted
    : { text: initial.text, project: listed, cursors: [] };
}

function showsAnotherPart(place: HistoryPlace, previous: HistoryPlace) {
  const { request } = place;
  const before = previous.request;

  return (
    request !== null &&
    before !== null &&
    "from" in request &&
    "from" in before &&
    request.session === before.session &&
    request.from === before.from
  );
}

function checkAccess(result: AsyncResult.AsyncResult<unknown, ClientError>) {
  return Option.exists(AsyncResult.error(result), (error) => error._tag === "Denied")
    ? Message.Denied()
    : undefined;
}

function identity({ model, props }: { model: Model; props: { owner: string } }) {
  return model.error === "Denied" ? undefined : { owner: props.owner, revision: model.revision };
}

function value<A>(query: AsyncResult.AsyncResult<A, ClientError>) {
  return AsyncResult.isSuccess(query) && !query.waiting ? query.value : null;
}

export const HistoryView = Html.component({
  name: "History",
  props: Schema.Struct({ owner: Schema.String, route: HistoryRoute }),
  slots: ["back"],
  model: Model,
  message: Message,
  restore: false,
  queries: {
    deletions: {
      query: Deletions,
      args: identity,
      onChange: (result) =>
        AsyncResult.isSuccess(result) && !result.waiting
          ? Message.Counted({ purges: result.value })
          : checkAccess(result),
    },
    sources: {
      query: Sources,
      args: (ctx) => (historyPlace(ctx.props.route).sources ? identity(ctx) : undefined),
      onChange: checkAccess,
    },
    projects: { query: Projects, args: identity, onChange: checkAccess },
    grants: {
      query: ClientGrants,
      args: (ctx) =>
        historyPlace(ctx.props.route).sources && !ctx.model.change && !ctx.model.client
          ? identity(ctx)
          : undefined,
      onChange: checkAccess,
    },
    usage: {
      query: Usage,
      args: (ctx) => {
        const { sources, request } = historyPlace(ctx.props.route);

        return sources || request || ctx.model.purges === null ? undefined : identity(ctx);
      },
      dropPrevious: true,
      onChange: checkAccess,
    },
    results: {
      query: Results,
      dropPrevious: true,
      args: ({ model, props }) => {
        const place = historyPlace(props.route);
        const search = currentSearch(model, place);

        return search && !place.request && !place.sources && model.purges !== null
          ? {
              owner: props.owner,
              revision: model.revision,
              submission: model.submission,
              search,
            }
          : undefined;
      },
      onChange: checkAccess,
    },
    timeline: {
      query: Timeline,
      dropPrevious: true,
      args: (ctx) => {
        const { model } = ctx;
        const { request } = historyPlace(ctx.props.route);
        const reader = identity(ctx);

        return reader && request && (!model.change || Redacted.value(model.change)._tag === "Move")
          ? {
              ...reader,
              submission: model.submission,
              request,
            }
          : undefined;
      },
      onChange: (result) =>
        AsyncResult.isSuccess(result) && !result.waiting
          ? Message.TimelineLoaded()
          : checkAccess(result),
    },
  },
}).make({
  init: ($) => $.set(initial).run(focusHeading),
  onPropsChange: ({ route }, previous) =>
    Equal.equals(historyPlace(route), historyPlace(previous.route))
      ? undefined
      : Message.ChangedRoute({ previous: previous.route }),
  update: {
    ChangedRoute: ($, { previous }) => {
      const place = historyPlace($.props.route);
      const before = historyPlace(previous);
      const { model } = $;
      const reopened = !Equal.equals(place.request, before.request);

      const next = $.evolve({
        ...(!model.saving && { change: null, client: null }),
        ...(!model.change && { saved: "" }),
        ...(model.submitted?.project !== place.listed && { submitted: null }),
        ...(place.sources !== before.sources && { revision: model.revision + 1 }),
        ...(reopened && { submission: model.submission + 1 }),
        ...(reopened &&
          (place.request === null || model.focus === null) && {
            returnTo: null,
            focus: place.request && "part",
          }),
      });

      return showsAnotherPart(place, before) ? next : next.run(focusHeading);
    },
    Denied: ($) => {
      const { route } = $.props;

      return $.set(denied($.model)).run(
        focusHeading,
        ...showHistory(route, startingPlace(route), "replace"),
      );
    },
    Counted: ($, { purges }) => {
      const { model } = $;

      if (model.error === "Denied" || model.purges === purges) {
        return model;
      }

      return $.evolve({
        purges,
        ...(!historyPlace($.props.route).sources &&
          model.purges !== null && { revision: model.revision + 1 }),
      });
    },
    Refresh: ($) =>
      $.evolve({
        revision: $.model.revision + 1,
        error: $.model.change ? $.model.error : null,
      }).run(focusHeading),
    Reset: ($) => {
      const place = historyPlace($.props.route);
      const search = currentSearch($.model, place);

      return $.evolve({
        submitted: null,
        saved: "",
        ...(search && Redacted.value(search.text) && { text: initial.text, picked: null }),
      }).run(focusHeading, ...showHistory($.props.route, { ...place, listed: null }, "push"));
    },
    Manage: ($) => {
      const place = historyPlace($.props.route);

      return $.evolve({ error: null }).run(
        ...showHistory($.props.route, { ...place, sources: !place.sources, request: null }, "push"),
      );
    },
    Typed: ($, { text }) => $.evolve({ text }),
    Filtered: ($, { project }) =>
      $.evolve({ picked: { project, listed: historyPlace($.props.route).listed } }),
    Searched: ($) => {
      const { owner, route } = $.props;
      const { text, submission, revision } = $.model;
      const place = historyPlace(route);
      const project = chosenProject($.model, place);

      return $.evolve({
        submission: submission + 1,
        picked: null,
        submitted: { text, project, cursors: [] },
        saved: "",
      }).run(
        focusHeading,
        refreshUsage.make({ owner, revision }),
        ...showHistory(route, { ...place, listed: project }, "push"),
      );
    },
    BrowsedProject: ($, { project }) => {
      const { route } = $.props;

      return $.evolve({ submission: $.model.submission + 1, submitted: null, saved: "" }).run(
        focusHeading,
        ...showHistory(route, { ...historyPlace(route), listed: project }, "push"),
      );
    },
    RetriedResults: ($) => $.evolve({ submission: $.model.submission + 1 }).run(focusHeading),
    Older: ($, { before }) => {
      const search = currentSearch($.model, historyPlace($.props.route));

      return search
        ? $.evolve({ submitted: { ...search, cursors: [...search.cursors, before] } }).run(
            focusHeading,
          )
        : $.model;
    },
    Newer: ($) => {
      const search = currentSearch($.model, historyPlace($.props.route));

      return search
        ? $.evolve({ submitted: { ...search, cursors: search.cursors.slice(0, -1) } }).run(
            focusHeading,
          )
        : $.model;
    },
    Opened: ($, { request }) => {
      const { route } = $.props;
      const place = historyPlace(route);

      return $.evolve({ returnTo: null, focus: "part" }).run(
        ...showHistory(
          route,
          { ...place, request },
          place.request?.session === request.session ? "replace" : "push",
        ),
      );
    },
    Followed: ($, { origin, ordinal }) => {
      const { route } = $.props;
      const { returnTo } = $.model;
      const place = historyPlace(route);

      const request =
        returnTo?.ordinal === ordinal && returnTo.request.session === origin.request.session
          ? returnTo.request
          : eventPage(origin.request.session, ordinal);

      return Equal.equals(request, place.request)
        ? $.evolve({ returnTo: origin }).run(focusTool(ordinal))
        : $.evolve({ returnTo: origin, focus: ordinal }).run(
            ...showHistory(route, { ...place, request }, "push"),
          );
    },
    PartRequested: ($, { request }) => {
      const { route } = $.props;

      return $.evolve({ focus: "part" }).run(
        ...showHistory(route, { ...historyPlace(route), request }, "replace"),
      );
    },
    TimelineLoaded: ($) =>
      $.model.focus !== null
        ? $.evolve({ focus: null }).run(
            $.model.focus === "part" ? focusPart : focusTool($.model.focus),
          )
        : $.model,
    Returned: ($) => {
      const { route } = $.props;

      return $.run(...showHistory(route, { ...historyPlace(route), request: null }, "push"));
    },
    OpenedClient: ($, { task }) => $.evolve({ client: task, error: null, saved: "" }),
    ClosedClient: ($, { notice }) =>
      $.model.client
        ? $.evolve({ client: null, saved: notice, revision: $.model.revision + 1 }).run(
            focusHeading,
          )
        : $.model,
    Proposed: ($, { change }) => $.evolve({ change, error: null, saved: "" }).run(focusHeading),
    Cancelled: ($) => {
      const { route } = $.props;
      const { error, revision } = $.model;
      const place = historyPlace(route);
      const next = error ? { ...place, listed: null, request: null } : place;

      return $.evolve({
        ...(Equal.equals(next, place) && { change: null }),
        ...(error && { submitted: null }),
        error: null,
        revision: revision + 1,
      }).run(focusHeading, ...showHistory(route, next, "replace"));
    },
    Confirmed: ($) => {
      const { change, saving } = $.model;

      return !change || saving
        ? $.model
        : $.evolve({ saving: true, error: null }).run(
            SaveHistory.make({ owner: $.props.owner, change }),
          );
    },
    Failed: ($, { reason }) => {
      const { route } = $.props;
      const { change, revision } = $.model;

      if (reason === "Denied") {
        return $.set(denied($.model)).run(
          focusHeading,
          ...showHistory(route, startingPlace(route), "replace"),
        );
      }

      if (!change) {
        return $.model;
      }

      const refused = Redacted.value(change);

      if (refused._tag !== "Move" && showsChange(refused, historyPlace(route))) {
        return $.evolve({ saving: false, error: reason });
      }

      return $.evolve({
        saving: false,
        change: null,
        saved:
          refused._tag !== "Move"
            ? "The hub didn't confirm your last change. Check the session or source before trying again."
            : reason === "Conflict"
              ? "The session changed elsewhere. Check its current project before moving it again."
              : "The hub didn't confirm the move. Check the session's current project before trying again.",
        revision: revision + 1,
      }).run(focusHeading);
    },
    Saved: ($) => {
      const { route } = $.props;
      const { change, revision } = $.model;
      const place = historyPlace(route);

      if (!change) {
        return $.model;
      }

      const applied = Redacted.value(change);

      const saved = {
        Approve: "Source approved. Preview the import on the paired machine.",
        Stop: "Imports stopped.",
        Move: "Session moved with its token counts.",
        Purge: "Session deleted.",
      }[applied._tag];

      const next =
        applied._tag === "Purge" && showsChange(applied, place)
          ? { sources: true, listed: null, request: null }
          : place;

      return $.evolve({
        saving: false,
        saved,
        ...(Equal.equals(next, place) && { change: null }),
        revision: revision + 1,
      }).run(focusHeading, ...showHistory(route, next, "replace"));
    },
    RequestedDownload: ($) =>
      $.evolve({ error: null, saved: "" }).run(ReadReceipts.make({ owner: $.props.owner })),
    ReceivedReceipts: ($, { receipts }) => {
      if (!historyPlace($.props.route).sources || $.model.change || $.model.client) {
        return $.model;
      }

      return Redacted.value(receipts).length === 0
        ? $.evolve({ saved: "There were no deletion receipts to download." })
        : $.run(download.make({ receipts }));
    },
    DownloadFailed: ($) =>
      historyPlace($.props.route).sources && !$.model.change && !$.model.client
        ? $.evolve({ error: "Unavailable" })
        : $.model,
  },
  view: (h, model) => {
    const { sources, projects, grants, deletions, usage, timeline: page, results } = h.queries;

    const place = historyPlace(h.props.route);
    const { request, sources: manage } = place;
    const { change } = model;
    const search = currentSearch(model, place);
    const data = value(projects);
    const list = value(sources);
    const pageResults = value(results);
    const browsing = search && !Redacted.value(search.text);
    const events = value(page);
    const counts = AsyncResult.isSuccess(usage) ? usage.value : null;
    const clients = value(grants);
    const blocked = model.error === "Denied";
    const title = request ? "Session details" : manage ? "Sources and access" : "Session history";

    const loading =
      (model.purges === null && deletions.waiting) ||
      [sources, projects, grants, usage, page, results].some((query) => query.waiting);

    const loadingMessage =
      counts && usage.waiting ? "Refreshing token counts…" : "Loading history…";

    function retry(message: string, onRetry: Message = Message.Refresh()) {
      return h.div
        .class("space-y-2")
        .children(
          h.p.attr("role", "alert").children(message),
          h.button.class(action).on("click", onRetry).children("Retry"),
        );
    }

    function content() {
      if (blocked) {
        return retry(
          "The hub refused this request. Check your account and permissions, then retry. The session, source or grant may no longer be available.",
        );
      }

      if (model.client) {
        return ClientEditor(h, {
          props: { owner: h.props.owner, task: Redacted.value(model.client), data },
          onEmit: {
            Closed: ({ notice }) => Message.ClosedClient({ notice }),
            Denied: () => Message.Denied(),
          },
          fallback: () =>
            h.div.class("space-y-2").children(
              h.p
                .attr("role", "alert")
                .children("Couldn't show this client. Check its access before trying again."),
              h.button
                .class(action)
                .on("click", Message.ClosedClient({ notice: "" }))
                .children("Back to clients"),
            ),
        });
      }

      if (change) {
        return confirmation(
          h,
          Redacted.value(change),
          data,
          list ?? [],
          model,
          events?.session.importProject,
        );
      }

      if (manage) {
        return h.div
          .class("space-y-4")
          .children(
            clients
              ? clientAccess(h, clients, data)
              : AsyncResult.isFailure(grants) &&
                  retry("Couldn't load client access. Check your connection and try again."),
            deletionReceipts(h, model),
            list
              ? management(h, data, list)
              : AsyncResult.isFailure(sources) &&
                  retry("Couldn't load import sources. Check your connection and try again."),
          );
      }

      if (request) {
        return events
          ? timeline(h, data, request, events, search ? Redacted.value(search.text) : "")
          : AsyncResult.isFailure(page) &&
              retry("Couldn't load this session. Check your connection and try again.");
      }

      return h.div.class("space-y-4").children(
        searchForm(h, { text: model.text, project: chosenProject(model, place) }, data),
        search &&
          (pageResults
            ? searchResults(h, data, search, pageResults)
            : h.div.children(
                AsyncResult.isFailure(results) &&
                  retry(
                    browsing
                      ? "Couldn't load sessions. Check your connection and try again."
                      : "Couldn't load matches. Check your connection or change the search.",
                    Message.RetriedResults(),
                  ),
                h.button
                  .class(action)
                  .on("click", Message.Reset())
                  .children(browsing ? "Close list" : "Clear search"),
              )),
        counts && (counts.length > 0 || !usage.waiting)
          ? totals(h, data, counts)
          : AsyncResult.isFailure(usage) &&
              retry("Couldn't load token counts. Check your connection and try again."),
      );
    }

    return h.div.class("text-sm wrap-anywhere").children(
      h.div
        .class(
          "flex min-h-14 flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2 sm:px-8",
        )
        .children(
          h.h1
            .class("scroll-mt-56 text-base font-semibold lg:scroll-mt-20")
            .ref(heading)
            .attr("tabindex", "-1")
            .children(model.client ? "Client access" : title),
          !change &&
            !model.client &&
            h.div.class("flex flex-wrap gap-1").children(
              h.props.route._tag === "Projects" && !manage && !request && h.slots.back,
              !blocked &&
                (request
                  ? h.button
                      .class(action)
                      .on("click", Message.Returned())
                      .children(browsing ? "Back to sessions" : "Back to matches")
                  : h.button
                      .class(action)
                      .on("click", Message.Manage())
                      .children(manage ? "Back to history" : "Sources and access")),
              !blocked && h.button.class(action).on("click", Message.Refresh()).children("Refresh"),
            ),
        ),
      h.div.class("mx-auto max-w-5xl space-y-4 px-4 py-5 sm:px-8").children(
        h.div
          .class("empty:sr-only")
          .attr("role", "status")
          .children(
            blocked ? "" : loading ? loadingMessage : model.saved,
            !blocked &&
              pageResults &&
              search &&
              h.span.class("sr-only").children(resultCount(pageResults, search.cursors.length + 1)),
          ),
        !blocked &&
          AsyncResult.isFailure(deletions) &&
          h.p
            .attr("role", "alert")
            .children(
              "Couldn't check for deletions. Check your connection. FleetFrog will try again automatically.",
            ),
        !blocked &&
          !model.client &&
          AsyncResult.isFailure(projects) &&
          retry(
            "Couldn't load project names or repository copies. You can still search history and manage access.",
          ),
        content(),
      ),
    );
  },
});

export const History = HistoryView.pipe(
  Component.provide([
    SaveHistory.layer,
    ReadReceipts.layer,
    Sources.layer,
    Projects.layer,
    Usage.layer,
    ClientGrants.layer,
    Deletions.layer,
    Results.layer,
    Timeline.layer,
  ]),
);
