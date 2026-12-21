import { Option, Redacted, Schema } from "effect";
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
import { confirmation, management, clientAccess, deletionReceipts } from "./management.ts";
import {
  action,
  eventPage,
  resultCount,
  searchForm,
  searchResults,
  timeline,
  totals,
} from "./reader.ts";

import type { ClientError } from "#/rpc/OwnerClient.ts";

function startingModel(project: string | undefined): Model {
  return project
    ? { ...initial, project, search: { text: initial.text, project, cursors: [] } }
    : initial;
}

function denied(model: Model, project: string | undefined): Model {
  return { ...startingModel(project), revision: model.revision + 1, error: "Denied" };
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
  props: Schema.Struct({ owner: Schema.String, fromProject: Schema.optionalKey(Schema.String) }),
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
      args: (ctx) => (ctx.model.manage ? identity(ctx) : undefined),
      onChange: checkAccess,
    },
    projects: { query: Projects, args: identity, onChange: checkAccess },
    grants: {
      query: ClientGrants,
      args: (ctx) =>
        ctx.model.manage && !ctx.model.change && !ctx.model.client ? identity(ctx) : undefined,
      onChange: checkAccess,
    },
    usage: {
      query: Usage,
      args: (ctx) =>
        ctx.model.manage || ctx.model.request || ctx.model.purges === null
          ? undefined
          : identity(ctx),
      dropPrevious: true,
      onChange: checkAccess,
    },
    results: {
      query: Results,
      dropPrevious: true,
      args: (ctx) =>
        ctx.model.search && !ctx.model.request && !ctx.model.manage && ctx.model.purges !== null
          ? {
              owner: ctx.props.owner,
              revision: ctx.model.revision,
              submission: ctx.model.submission,
              search: ctx.model.search,
            }
          : undefined,
      onChange: checkAccess,
    },
    timeline: {
      query: Timeline,
      dropPrevious: true,
      args: (ctx) =>
        ctx.model.request && (!ctx.model.change || Redacted.value(ctx.model.change)._tag === "Move")
          ? {
              owner: ctx.props.owner,
              revision: ctx.model.revision,
              submission: ctx.model.submission,
              request: ctx.model.request,
            }
          : undefined,
      onChange: (result) =>
        AsyncResult.isSuccess(result) && !result.waiting
          ? Message.TimelineLoaded()
          : checkAccess(result),
    },
  },
}).make({
  init: ($) => $.set(startingModel($.props.fromProject)).run(focusHeading),
  update: {
    Denied: ($) => $.set(denied($.model, $.props.fromProject)).run(focusHeading),
    Counted: ($, { purges }) => {
      const { model } = $;

      if (model.error === "Denied" || model.purges === purges) {
        return model;
      }

      return $.evolve({
        purges,
        ...(!model.manage && model.purges !== null && { revision: model.revision + 1 }),
      });
    },
    Refresh: ($) =>
      $.evolve({
        revision: $.model.revision + 1,
        error: $.model.change ? $.model.error : null,
      }).run(focusHeading),
    Reset: ($) =>
      $.evolve({
        search: null,
        saved: "",
        ...($.model.search &&
          Redacted.value($.model.search.text) && { text: initial.text, project: "" }),
      }).run(focusHeading),
    Manage: ($) =>
      $.evolve({
        manage: !$.model.manage,
        error: null,
        saved: "",
        revision: $.model.revision + 1,
      }).run(focusHeading),
    Typed: ($, { text }) => $.evolve({ text }),
    Filtered: ($, { project }) => $.evolve({ project }),
    Searched: ($) =>
      $.evolve({
        submission: $.model.submission + 1,
        search: { text: $.model.text, project: $.model.project, cursors: [] },
        saved: "",
      })
        .run(focusHeading)
        .run(refreshUsage.make({ owner: $.props.owner, revision: $.model.revision })),
    BrowsedProject: ($, { project }) =>
      $.evolve({
        submission: $.model.submission + 1,
        search: { text: initial.text, project, cursors: [] },
        saved: "",
      }).run(focusHeading),
    RetriedResults: ($) => $.evolve({ submission: $.model.submission + 1 }).run(focusHeading),
    Older: ($, { before }) => {
      const { search } = $.model;

      return search
        ? $.evolve({ search: { ...search, cursors: [...search.cursors, before] } }).run(
            focusHeading,
          )
        : $.model;
    },
    Newer: ($) => {
      const { search } = $.model;

      return search
        ? $.evolve({ search: { ...search, cursors: search.cursors.slice(0, -1) } }).run(
            focusHeading,
          )
        : $.model;
    },
    Opened: ($, { request }) =>
      $.evolve({ request, returnTo: null, focus: "part" }).run(focusHeading),
    Followed: ($, { origin, ordinal }) => {
      const { returnTo, submission } = $.model;

      const request =
        returnTo?.ordinal === ordinal && returnTo.request.session === origin.request.session
          ? returnTo.request
          : eventPage(origin.request.session, ordinal);

      return $.evolve({
        request,
        returnTo: origin,
        focus: ordinal,
        submission: submission + 1,
      }).run(focusHeading);
    },
    PartRequested: ($, { request }) => $.evolve({ request, focus: "part" }),
    TimelineLoaded: ($) =>
      $.model.focus !== null
        ? $.evolve({ focus: null }).run(
            $.model.focus === "part" ? focusPart : focusTool($.model.focus),
          )
        : $.model,
    Returned: ($) =>
      $.evolve({
        request: null,
        returnTo: null,
        focus: null,
        saved: "",
        submission: $.model.submission + 1,
      }).run(focusHeading),
    OpenedClient: ($, { task }) => $.evolve({ client: task, error: null, saved: "" }),
    ClosedClient: ($, { notice }) =>
      $.model.client
        ? $.evolve({ client: null, saved: notice, revision: $.model.revision + 1 }).run(
            focusHeading,
          )
        : $.model,
    Proposed: ($, { change }) => $.evolve({ change, error: null, saved: "" }).run(focusHeading),
    Cancelled: ($) =>
      $.evolve({
        change: null,
        error: null,
        revision: $.model.revision + 1,
        ...($.model.error && { request: null, returnTo: null, search: null }),
      }).run(focusHeading),
    Confirmed: ($) => {
      const { change, saving } = $.model;

      return !change || saving
        ? $.model
        : $.evolve({ saving: true, error: null }).run(
            SaveHistory.make({ owner: $.props.owner, change }),
          );
    },
    Failed: ($, { reason }) => {
      const { change, revision } = $.model;

      if (reason === "Denied") {
        return $.set(denied($.model, $.props.fromProject)).run(focusHeading);
      }

      if (!change) {
        return $.model;
      }

      const operation = Redacted.value(change)._tag;

      if (operation === "Move") {
        return $.evolve({
          saving: false,
          change: null,
          saved:
            reason === "Conflict"
              ? "The session changed elsewhere. Check its current project before moving it again."
              : "The hub didn't confirm the move. Check the session's current project before trying again.",
          revision: revision + 1,
        }).run(focusHeading);
      }

      return $.evolve({ saving: false, error: reason });
    },
    Saved: ($) => {
      const { change, revision } = $.model;

      if (!change) {
        return $.model;
      }

      const operation = Redacted.value(change)._tag;

      const saved = {
        Approve: "Source approved. Preview the import on the paired machine.",
        Stop: "Imports stopped.",
        Move: "Session moved with its token counts.",
        Purge: "Session deleted.",
      }[operation];

      return $.evolve({
        saving: false,
        saved,
        change: null,
        revision: revision + 1,
        ...(operation === "Purge" && {
          search: null,
          request: null,
          returnTo: null,
          manage: true,
        }),
      }).run(focusHeading);
    },
    RequestedDownload: ($) =>
      $.evolve({ error: null, saved: "" }).run(ReadReceipts.make({ owner: $.props.owner })),
    ReceivedReceipts: ($, { receipts }) => {
      if (!$.model.manage || $.model.change || $.model.client) {
        return $.model;
      }

      return Redacted.value(receipts).length === 0
        ? $.evolve({ saved: "There were no deletion receipts to download." })
        : $.run(download.make({ receipts }));
    },
    DownloadFailed: ($) =>
      $.model.manage && !$.model.change && !$.model.client
        ? $.evolve({ error: "Unavailable" })
        : $.model,
  },
  view: (h, model) => {
    const { sources, projects, grants, deletions, usage, timeline: page, results } = h.queries;

    const { request, search, change, manage } = model;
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
        searchForm(h, model, data),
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
              h.props.fromProject && !manage && !request && h.slots.back,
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
