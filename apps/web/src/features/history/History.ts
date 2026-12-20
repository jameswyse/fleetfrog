import { Layer, Option, Redacted, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component } from "effect/ui";
import { Html } from "effect/ui/html";

import { confirmation, management, clientAccess, deletionReceipts } from "./management.ts";
import { action, matches, searchForm, timeline, totals } from "./reader.ts";
import {
  Message,
  Model,
  initial,
  heading,
  focusHeading,
  Sources,
  Projects,
  Usage,
  refreshUsage,
  ClientGrants,
  Deletions,
  Matches,
  Timeline,
  save,
  download,
} from "./state.ts";

import type { ProjectError } from "@fleetfrog/protocol/projects";

function denied(model: Model): Model {
  return { ...initial, revision: model.revision + 1, error: "Denied" };
}

function checkAccess(result: AsyncResult.AsyncResult<unknown, ProjectError>) {
  return Option.exists(AsyncResult.error(result), (error) => error.reason === "Denied")
    ? Message.Denied()
    : undefined;
}

function identity({ model, props }: { model: Model; props: { owner: string } }) {
  return model.error === "Denied" ? undefined : { owner: props.owner, revision: model.revision };
}

function value<A>(query: AsyncResult.AsyncResult<A, ProjectError>) {
  return AsyncResult.isSuccess(query) && !query.waiting ? query.value : null;
}

export const History = Html.component({
  name: "History",
  props: Schema.Struct({ owner: Schema.String }),
  model: Model,
  message: Message,
  restore: false,
  queries: {
    sources: { query: Sources, args: identity, onChange: checkAccess },
    projects: { query: Projects, args: identity, onChange: checkAccess },
    grants: {
      query: ClientGrants,
      args: (ctx) => (ctx.model.manage && !ctx.model.change ? identity(ctx) : undefined),
      onChange: checkAccess,
    },
    receipts: {
      query: Deletions,
      args: (ctx) => (ctx.model.manage && !ctx.model.change ? identity(ctx) : undefined),
      onChange: checkAccess,
    },
    usage: {
      query: Usage,
      args: (ctx) => (ctx.model.manage || ctx.model.request ? undefined : identity(ctx)),
      dropPrevious: true,
      onChange: checkAccess,
    },
    matches: {
      query: Matches,
      args: (ctx) =>
        ctx.model.search && !ctx.model.request && !ctx.model.manage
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
      args: (ctx) =>
        ctx.model.request && !ctx.model.change
          ? { owner: ctx.props.owner, revision: ctx.model.revision, request: ctx.model.request }
          : undefined,
      onChange: checkAccess,
    },
  },
})
  .make({
    init: ($) => $.set(initial).run(focusHeading),
    update: {
      Denied: ($) => $.set(denied($.model)).run(focusHeading),
      Refresh: ($) =>
        $.evolve({
          revision: $.model.revision + 1,
          error: $.model.change ? $.model.error : null,
          saved: "",
        }).run(focusHeading),
      Reset: ($) =>
        $.evolve({ search: null, request: null, text: initial.text, project: "", saved: "" }).run(
          focusHeading,
        ),
      Manage: ($) =>
        $.evolve({ manage: !$.model.manage, saved: "", revision: $.model.revision + 1 }).run(
          focusHeading,
        ),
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
      RetriedMatches: ($) => $.evolve({ submission: $.model.submission + 1 }).run(focusHeading),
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
      Opened: ($, { request }) => $.evolve({ request }).run(focusHeading),
      Returned: ($) => $.evolve({ request: null }).run(focusHeading),
      Proposed: ($, { change }) => $.evolve({ change, saved: "" }).run(focusHeading),
      Cancelled: ($) =>
        $.evolve({
          change: null,
          error: null,
          ...($.model.error && { request: null, search: null, revision: $.model.revision + 1 }),
        }).run(focusHeading),
      Confirmed: ($) => {
        const { change, saving } = $.model;

        return !change || saving
          ? $.model
          : $.evolve({ saving: true, error: null }).run(
              save.make({ owner: $.props.owner, change }),
            );
      },
      Failed: ($, { reason }) =>
        reason === "Denied"
          ? $.set(denied($.model)).run(focusHeading)
          : $.model.saving
            ? $.evolve({ saving: false, error: reason })
            : $.model,
      Saved: ($) => {
        const { change, revision } = $.model;

        if (!change) {
          return $.model;
        }

        const operation = Redacted.value(change)._tag;

        const saved = {
          Approve: "Source approved. Preview the import on the paired machine.",
          Stop: "Imports stopped.",
          Permit: "History access updated.",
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
            manage: true,
          }),
        }).run(focusHeading);
      },
      Downloaded: ($, { receipts }) => $.run(download.make({ receipts })),
    },
    view: (h, model) => {
      const {
        sources,
        projects,
        grants,
        receipts,
        usage,
        timeline: page,
        matches: results,
      } = h.queries;

      const { request, search, change, manage } = model;
      const data = value(projects);
      const list = value(sources);
      const hits = value(results);
      const events = value(page);
      const counts = AsyncResult.isSuccess(usage) ? usage.value : null;
      const clients = value(grants);
      const deletions = value(receipts);
      const blocked = model.error === "Denied";
      const failed = AsyncResult.isFailure(sources) || AsyncResult.isFailure(projects);

      const loading = [sources, projects, grants, receipts, usage, page, results].some(
        (query) => query.waiting,
      );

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

        if (failed) {
          return retry("Couldn't load history. Check your connection and try again.");
        }

        if (!list || !data) {
          return null;
        }

        if (change) {
          return confirmation(h, Redacted.value(change), data, list, model);
        }

        if (manage) {
          return h.div
            .class("space-y-4")
            .children(
              deletions
                ? deletionReceipts(h, deletions)
                : AsyncResult.isFailure(receipts) &&
                    retry("Couldn't load deletion receipts. Check your connection and try again."),
              management(h, data, list),
              clients
                ? clientAccess(h, clients)
                : AsyncResult.isFailure(grants) &&
                    retry("Couldn't load client access. Check your connection and try again."),
            );
        }

        if (request) {
          return events
            ? timeline(h, data, request, events, search ? Redacted.value(search.text) : "")
            : AsyncResult.isFailure(page) &&
                retry("Couldn't load this session. Check your connection and try again.");
        }

        return h.div
          .class("space-y-4")
          .children(
            searchForm(h, model, data),
            search &&
              (hits
                ? matches(h, data, search, hits)
                : h.div.children(
                    AsyncResult.isFailure(results) &&
                      retry(
                        "Couldn't load matches. Check your connection or change the search.",
                        Message.RetriedMatches(),
                      ),
                    h.button.class(action).on("click", Message.Reset()).children("Clear search"),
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
              .children(
                request ? "Codex session" : manage ? "Sources and access" : "Codex history",
              ),
            !blocked &&
              !change &&
              h.div.class("flex flex-wrap gap-1").children(
                request
                  ? h.button
                      .class(action)
                      .on("click", Message.Returned())
                      .children("Back to matches")
                  : h.button
                      .class(action)
                      .on("click", Message.Manage())
                      .children(manage ? "Back to history" : "Sources and access"),
                h.button.class(action).on("click", Message.Refresh()).children("Refresh"),
              ),
          ),
        h.div.class("mx-auto max-w-5xl space-y-4 px-4 py-5 sm:px-8").children(
          h.div
            .class("empty:sr-only")
            .attr("role", "status")
            .children(blocked || failed ? "" : loading ? loadingMessage : model.saved),
          content(),
        ),
      );
    },
  })
  .pipe(
    Component.provide(
      Layer.mergeAll(
        Sources.layer,
        Projects.layer,
        Usage.layer,
        ClientGrants.layer,
        Deletions.layer,
        Matches.layer,
        Timeline.layer,
      ),
    ),
  );
