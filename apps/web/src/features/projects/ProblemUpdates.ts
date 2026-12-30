import { Effect, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { MessageSquarePlus } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { OwnerClient } from "#/rpc/OwnerClient.ts";
import { agentNames } from "#/ui/agentNames.ts";
import { Button } from "#/ui/Button.ts";
import { Icon } from "#/ui/Icon.ts";
import { plural } from "#/ui/plural.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import {
  ProblemUpdate,
  problemLimits,
  UpdateVersion,
  ProjectProblem,
} from "@fleetfrog/protocol/projects";

import { numbered } from "../sessions/eventPlace.ts";
import { instant, sessionTitle } from "../sessions/sessionsView.ts";
import { clientNames, ReadClients } from "./clientNames.ts";
import { icon } from "./directoryIcons.ts";
import { subtle } from "./directoryModel.ts";
import { textField, refused } from "./problemFields.ts";
import { reporterName } from "./problemOrigin.ts";
import { ReadProblems, ReadRankedProblems, problemsOf } from "./problemQueries.ts";

const Action = UiSchema.TaggedEnum({
  Post: { commandId: Schema.String },
  Edit: UpdateVersion.fields,
  Delete: UpdateVersion.fields,
});

export const UpdateDraft = Schema.Struct({ action: Action, text: Schema.String });
const Events = UiSchema.TaggedEnum({ DraftChanged: { draft: Schema.NullOr(UpdateDraft) } });

const Message = UiSchema.TaggedEnum({
  Toggled: {},
  Started: { action: Action, text: Schema.String },
  Typed: { text: Schema.String },
  Submitted: {},
  Cancelled: {},
  Saved: {},
  Failed: { error: Schema.String },
});

const field = Html.ref("Update", "textarea");
const add = Html.ref("Add update", "button");
const cancel = Html.ref("Keep update", "button");
const edit = Html.ref("Edit update", "button");
const remove = Html.ref("Delete update", "button");

class SaveUpdate extends Command.Service<SaveUpdate>()("Projects/saveUpdate", {
  args: {
    ...problemsOf,
    problem: ProjectProblem.fields.problemId,
    action: Action,
    text: Schema.String,
  },
  success: Message,
  invalidates: ({ owner, projectId }) => [ReadProblems.entry({ owner, projectId })],
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      OwnerClient,
      (api) =>
        ({ owner, projectId, problem, action, text }) =>
          api
            .write(owner, (connection) =>
              connection.request((client) =>
                Action.match(action, {
                  Post: ({ commandId }) =>
                    client("PostProblemUpdate", { projectId, problem, commandId, text }).pipe(
                      Effect.asVoid,
                    ),
                  Edit: ({ updateId, version }) =>
                    client("EditProblemUpdate", { projectId, updateId, version, text }).pipe(
                      Effect.asVoid,
                    ),
                  Delete: ({ updateId, version }) =>
                    client("DeleteProblemUpdate", { projectId, updateId, version }).pipe(
                      Effect.asVoid,
                    ),
                }),
              ),
            )
            .pipe(
              Effect.match({
                onSuccess: () => Message.Saved(),
                onFailure: (error) =>
                  Message.Failed({
                    error:
                      error._tag === "Denied"
                        ? refused
                        : error._tag === "Conflict"
                          ? "This changed. Cancel and check the latest updates."
                          : "Couldn't save. Check your connection and try again.",
                  }),
              }),
              Effect.tap(() => ReadRankedProblems.invalidate()),
            ),
    ),
  );
}

const idle = { action: null, text: "", error: null, invalid: null, announcement: "" };
const saved = { Post: "Update posted.", Edit: "Update saved.", Delete: "Update deleted." };

export const ProblemUpdates = Html.component({
  name: "ProblemUpdates",
  props: Schema.Struct({
    ...problemsOf,
    problem: ProjectProblem.fields.problemId,
    title: Schema.String,
    updates: Schema.Array(ProblemUpdate),
    expanded: Schema.Boolean,
    row: Schema.Boolean,
    draft: Schema.optional(UpdateDraft),
  }),
  slots: ["actions", "manage"],
  model: Schema.Struct({
    expanded: Schema.Boolean,
    action: Schema.NullOr(Action),
    text: Schema.String,
    error: Schema.NullOr(Schema.String),
    invalid: Schema.NullOr(Schema.String),
    announcement: Schema.String,
  }),
  queries: { clients: { query: ReadClients, args: ({ props: { owner } }) => ({ owner }) } },
  message: Message,
  events: Events,
})
  .make({
    init: ({ props }) => ({ ...idle, ...props.draft, expanded: props.expanded }),
    update: {
      Toggled: ($) => $.evolve({ expanded: !$.model.expanded }),
      Started: ($, { action, text }) =>
        $.evolve({ ...idle, action, text, expanded: true }).run(
          action._tag === "Delete"
            ? HtmlCommand.focus(cancel, () => Component.noop)
            : HtmlCommand.focus(field, () => Component.noop),
        ),
      Typed: ($, { text }) => {
        const { action } = $.model;

        return action
          ? $.evolve({ text, invalid: null, error: null }).emit(
              Events.DraftChanged({ draft: { action, text } }),
            )
          : $.model;
      },
      Submitted: ($) => {
        const { action, text } = $.model;
        const { owner, projectId, problem } = $.props;

        if (!action) {
          return $.model;
        }

        const length = text.trim().length;

        if (action._tag !== "Delete" && (!length || length > problemLimits.update)) {
          return $.evolve({
            invalid: length ? "Keep the update to 500 characters." : "Enter an update.",
          }).run(HtmlCommand.focus(field, () => Component.noop));
        }

        return $.evolve({ error: null }).run(
          SaveUpdate.make({ owner, projectId, problem, action, text: text.trim() }).pipe(
            Command.afterRefetch("5 seconds"),
          ),
        );
      },
      Cancelled: ($) => {
        const { action } = $.model;

        const target =
          action &&
          action._tag !== "Post" &&
          $.props.updates.some((u) => u.updateId === action.updateId)
            ? (action._tag === "Edit" ? edit : remove).at(action.updateId)
            : add;

        return $.evolve(idle)
          .emit(Events.DraftChanged({ draft: null }))
          .run(HtmlCommand.focus(target, () => Component.noop));
      },
      Saved: ($) =>
        $.evolve({ ...idle, announcement: $.model.action ? saved[$.model.action._tag] : "" })
          .emit(Events.DraftChanged({ draft: null }))
          .run(HtmlCommand.focus(add, () => Component.noop)),
      Failed: ($, { error }) => $.evolve({ error }),
    },
    view: (h, { expanded, action, text: draft, invalid, error, announcement }) => {
      const { updates, title, projectId, problem, row } = h.props;
      const names = clientNames(h.queries.clients);
      const saving = h.isRunning(SaveUpdate);
      const deleting = action?._tag === "Delete";
      const label = action?._tag === "Edit" ? "Edit update" : "New update";
      const submit = { Delete: "Delete update", Edit: "Save changes", Post: "Post update" };
      const more = updates.length > 0;
      const open = expanded || h.props.expanded;
      const toggle = more && !h.props.expanded && !action;

      const addButton = h.button
        .ref(add)
        .attr("aria-label", "Add update: " + title)
        .on("click", () =>
          Message.Started({
            action: Action.Post({ commandId: SecureRandom.uuidV4Unsafe() }),
            text: "",
          }),
        );

      return h.div.class("contents").children(
        (!row || more || action) &&
          h.div
            .class("mt-1 max-w-[95ch] text-sm" + (row ? " @lg:col-start-2 @4xl:col-end-4" : ""))
            .children(
              toggle &&
                h.button
                  .class("me-4 min-h-8 font-medium text-accent-text hover:underline")
                  .attrs({
                    "aria-expanded": open ? "true" : "false",
                    "aria-label":
                      (open ? "Hide updates" : plural(updates.length, "update")) + " for " + title,
                  })
                  .on("click", Message.Toggled())
                  .children(open ? "Hide updates" : plural(updates.length, "update")),
              open &&
                more &&
                h.ol
                  .attr("aria-label", "Updates")
                  .class("my-1 space-y-3 border-s-2 border-line ps-3")
                  .children(
                    updates.map((update) => {
                      const { updateId, version, text, author, createdAt, source, reportedOrigin } =
                        update;

                      const at = instant(createdAt);
                      const target = { updateId, version };

                      return h.li
                        .key(updateId)
                        .class("flex items-start gap-2")
                        .children(
                          h.div.class("min-w-0 flex-1").children(
                            h.div
                              .class(
                                "flex flex-wrap items-center gap-x-3 text-[0.8125rem] text-ink-muted",
                              )
                              .children(
                                h.bdi
                                  .class("font-medium text-ink")
                                  .children(
                                    author === null
                                      ? "You"
                                      : source
                                        ? agentNames[source.tool]
                                        : reporterName(author, names, reportedOrigin),
                                  ),
                                at && RelativeTime(h, { key: updateId, props: { at } }),
                                source &&
                                  h.a
                                    .attr(
                                      "href",
                                      AppRoute.Session.href({
                                        params: { session: source.session },
                                        search: {
                                          project: projectId,
                                          at: source.from,
                                          ...numbered(source.numbering),
                                        },
                                      }),
                                    )
                                    .class(
                                      "max-w-full truncate text-accent-text hover:underline sm:max-w-[32ch]",
                                    )
                                    .children(sessionTitle(source)),
                              ),
                            h.p
                              .attr("dir", "auto")
                              .class("whitespace-pre-wrap wrap-anywhere")
                              .children(text),
                          ),
                          author === null &&
                            !action &&
                            h.span.class("flex").children(
                              h.button
                                .ref(edit.at(updateId))
                                .class(subtle + " pointer-coarse:size-11")
                                .attrs({
                                  "aria-label": "Edit update: " + text,
                                  title: "Edit update",
                                })
                                .on("click", Message.Started({ action: Action.Edit(target), text }))
                                .children(icon(h, "edit")),
                              h.button
                                .ref(remove.at(updateId))
                                .class(subtle + " hover:text-danger pointer-coarse:size-11")
                                .attrs({
                                  "aria-label": "Delete update: " + text,
                                  title: "Delete update",
                                })
                                .on(
                                  "click",
                                  Message.Started({ action: Action.Delete(target), text }),
                                )
                                .children(icon(h, "trash")),
                            ),
                        );
                    }),
                  ),
              action
                ? h.div.class("mt-2 space-y-2").children(
                    deleting
                      ? h.div.children(
                          h.p.class("font-medium").children("Delete this update permanently?"),
                          h.p.attr("dir", "auto").class("wrap-anywhere").children(draft),
                        )
                      : textField(h, {
                          label,
                          name: "update-" + problem,
                          value: draft,
                          limit: problemLimits.update,
                          showCount: true,
                          saving,
                          autofocus: false,
                          error: invalid,
                          ref: field,
                          enterSubmits: false,
                          onInput: (text) => Message.Typed({ text }),
                          submitted: Message.Submitted(),
                        }),
                    error && h.p.attr("role", "alert").class("text-danger").children(error),
                    h.div.class("flex justify-end gap-2").children(
                      Button(h, { disabled: saving, onPress: Message.Cancelled() })
                        .ref(cancel)
                        .children("Cancel"),
                      Button(h, {
                        tone: deleting ? "danger" : "primary",
                        disabled: saving,
                        onPress: Message.Submitted(),
                      }).children(submit[action._tag]),
                    ),
                  )
                : (more ? open : !row) &&
                    addButton
                      .class(
                        "min-h-8 font-medium text-accent-text hover:underline pointer-coarse:min-h-11",
                      )
                      .children("Add update"),
            ),
        row &&
          h.div
            .class(
              "flex min-h-9 items-center justify-end gap-2 @max-4xl:mt-1 @max-lg:-mx-2 @max-lg:gap-1 @lg:col-start-2 @4xl:col-start-3 @4xl:row-start-1 @4xl:-mt-2 @4xl:self-start",
            )
            .children(
              h.slots.actions,
              !more &&
                addButton
                  .class(subtle + " @max-lg:size-11")
                  .attr("title", "Add update")
                  .disabled(action !== null)
                  .children(Icon(h, MessageSquarePlus, "size-4")),
              h.slots.manage,
            ),
        h.p.attr("role", "status").class("sr-only").children(announcement),
      );
    },
  })
  .pipe(Component.provide([ReadClients.layer, SaveUpdate.layer]));
