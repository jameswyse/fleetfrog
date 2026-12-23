import { Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { Search } from "lucide";

import { WriteRejected } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { gitHost } from "#/ui/gitHost.ts";
import { HostIcon, Icon } from "#/ui/Icon.ts";
import { plural } from "#/ui/plural.ts";
import { TextField } from "#/ui/TextField.ts";
import { Repository } from "@fleetfrog/protocol/domain/fleet";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import {
  maximumRepositoryGroupNameLength,
  RepositoryGroupId,
} from "@fleetfrog/protocol/domain/repositoryLayout";

import { LayoutError, layoutFailure } from "./gridLayout.ts";
import { editGroup } from "./layoutChanges.ts";
import { groupOf } from "./repositoryLayout.ts";
import { CurrentLayout, RepositoryLayoutService } from "./RepositoryLayoutService.ts";

import type { RepositoryLayout } from "@fleetfrog/protocol/domain/repositoryLayout";

function nameProblem(name: string, id: RepositoryGroupId, layout: RepositoryLayout) {
  const trimmed = name.trim();

  if (trimmed === "") {
    return new WriteRejected("EmptyName");
  }

  return layout.groups.some(
    (group) => group.id !== id && group.name.toLowerCase() === trimmed.toLowerCase(),
  )
    ? new WriteRejected("DuplicateName")
    : null;
}

function repositoryPath(repository: Repository) {
  return repository.identity._tag === "Remote" ? repository.identity.path : "No remote";
}

const Members = Schema.Array(RepositoryKey);

const Props = Schema.Struct({
  repositories: Schema.Array(Repository),
  id: RepositoryGroupId,
  name: Schema.NullOr(Schema.String),
  initialMembers: Members,
});

const Message = UiSchema.TaggedEnum({
  ChangedName: { name: Schema.String },
  Filtered: { query: Schema.String },
  CheckedRepository: { key: RepositoryKey, checked: Schema.Boolean },
  Closed: {},
  Submitted: {},
  Saved: {},
  Failed: { error: LayoutError },
});

const Events = UiSchema.TaggedEnum({ Closed: {} });
const nameRef = Html.ref("Group name", "input");

class SaveGroup extends Command.Service<SaveGroup>()("web/SaveRepositoryGroup", {
  args: {
    id: RepositoryGroupId,
    name: Schema.String,
    members: Members,
    touched: Members,
    creating: Schema.Boolean,
  },
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.map(RepositoryLayoutService, (service) => ({ id, name, members, touched, creating }) => {
      const edit = {
        id,
        name,
        members,
        added: touched.filter((key) => members.includes(key)),
        removed: touched.filter((key) => !members.includes(key)),
      };

      return service
        .change((current) => {
          if (!creating && !current.groups.some((group) => group.id === id)) {
            return new WriteRejected("MissingGroup");
          }

          return nameProblem(name, id, current) ?? editGroup(current, edit);
        })
        .pipe(
          Effect.match({
            onSuccess: () => Message.Saved(),
            onFailure: (error) => Message.Failed({ error }),
          }),
        );
    }),
  );
}

export const GroupDialog = Html.component({
  name: "GroupDialog",
  props: Props,
  model: Schema.Struct({
    name: Schema.String,
    query: Schema.String,
    members: Members,
    touched: Members,
    problem: Schema.NullOr(Schema.String),
    error: Schema.NullOr(Schema.String),
    saving: Schema.Boolean,
  }),
  message: Message,
  events: Events,
  queries: { layout: { query: CurrentLayout, args: () => ({}) } },
})
  .make({
    init: ({ props }) => ({
      name: props.name ?? "",
      query: "",
      members: props.initialMembers,
      touched: [],
      problem: null,
      error: null,
      saving: false,
    }),
    update: {
      ChangedName: ($, { name }) => $.evolve({ name, problem: null }),
      Filtered: ($, { query }) => $.evolve({ query }),
      CheckedRepository: ($, { key, checked }) =>
        $.evolve({
          touched: (keys) => (keys.includes(key) ? keys : [...keys, key]),
          members: (keys) => (checked ? [...keys, key] : keys.filter((other) => other !== key)),
        }),
      Closed: ($) => $.emit(Events.Closed()),
      Saved: ($) => $.emit(Events.Closed()),
      Failed: ($, { error }) => {
        const message = layoutFailure(error);

        const failure =
          error._tag === "WriteRejected" &&
          (error.reason === "DuplicateName" || error.reason === "EmptyName")
            ? { problem: message }
            : { error: message };

        return $.evolve({ ...failure, saving: false }).run(
          HtmlCommand.focus(nameRef, () => Component.noop),
        );
      },
      Submitted: ($) => {
        const { layout } = $.queries;

        if ($.model.saving || !AsyncResult.isSuccess(layout)) {
          return $.model;
        }

        const { id } = $.props;
        const { name, members, touched } = $.model;

        const problem = nameProblem(name, id, layout.value);

        return problem === null
          ? $.evolve({ saving: true, error: null }).run(
              SaveGroup.make({
                id,
                name: name.trim(),
                members,
                touched,
                creating: $.props.name === null,
              }),
            )
          : $.evolve({ problem: layoutFailure(problem) }).run(
              HtmlCommand.focus(nameRef, () => Component.noop),
            );
      },
    },
    view: (h, { name, query, members, problem, error, saving }) => {
      const { id, repositories } = h.props;
      const creating = h.props.name === null;
      const layout = AsyncResult.isSuccess(h.queries.layout) ? h.queries.layout.value : null;
      const needle = query.trim().toLowerCase();

      const listed = repositories.filter((repository) =>
        [repository.label, repositoryPath(repository)].some((text) =>
          text.toLowerCase().includes(needle),
        ),
      );

      const selected = new Set(members);
      const pinnedMembers = layout?.pinned.filter((key) => selected.has(key)).length ?? 0;

      return Dialog(h, {
        key: "group",
        open: true,
        title: creating ? "New group" : `Edit ${h.props.name}`,
        onClose: Message.Closed(),
        dismissible: !saving,
        content: [
          h.form
            .attr("novalidate", "")
            .on("submit", Message.Submitted())
            .class("space-y-4 text-sm")
            .children(
              TextField(h, {
                label: "Name",
                name: "name",
                disabled: saving,
                value: name,
                element: h.input.ref(nameRef).attrs({
                  autocomplete: "off",
                  autofocus: "",
                  maxlength: String(maximumRepositoryGroupNameLength),
                }),
                ...(problem === null ? undefined : { error: problem }),
                onUpdate: (value) => Message.ChangedName({ name: value }),
              }),
              h.fieldset.class("min-w-0 space-y-2").children(
                h.legend
                  .class("flex w-full items-baseline justify-between gap-3 font-medium")
                  .children(
                    "Repositories",
                    h.span
                      .class("font-normal text-ink-muted tabular-nums")
                      .children(`${members.length} selected`),
                  ),
                h.div.class("relative").children(
                  Icon(
                    h,
                    Search,
                    "pointer-events-none absolute start-2.5 top-1/2 -translate-y-1/2 text-ink-muted",
                  ),
                  h.input
                    .attrs({
                      type: "search",
                      "aria-label": "Filter repositories",
                      placeholder: "Filter repositories",
                    })
                    .value(query)
                    .on("input", ({ value }) => Message.Filtered({ query: value }))
                    .on(
                      "keydown",
                      ({ key, composing }) =>
                        key === "Enter" && !composing ? Message.Filtered({ query }) : undefined,
                      { preventDefault: true },
                    )
                    .class("min-h-9 w-full rounded-md border border-line bg-canvas ps-8 pe-2.5"),
                ),
                h.ul
                  .class("max-h-72 overflow-auto overscroll-contain rounded-md border border-line")
                  .children(
                    listed.length === 0 &&
                      h.li
                        .class("px-3 py-6 text-center text-ink-muted")
                        .children("No repositories match."),
                    listed.map((repository) => {
                      const current = layout && groupOf(layout, repository);

                      return h.li
                        .key(repository.key)
                        .class("border-b border-line last:border-b-0")
                        .children(
                          h.label
                            .class(
                              "flex cursor-pointer items-center gap-3 px-3 py-2 hover:bg-surface-raised",
                            )
                            .children(
                              h.input
                                .attr("type", "checkbox")
                                .disabled(saving)
                                .checked(selected.has(repository.key))
                                .on("change", ({ checked }) =>
                                  Message.CheckedRepository({ key: repository.key, checked }),
                                )
                                .class("size-4 shrink-0 accent-accent"),
                              HostIcon(h, gitHost(repository.identity), "text-ink-muted"),
                              h.span
                                .class("grid min-w-0 flex-1")
                                .children(
                                  h.span.class("truncate font-medium").children(repository.label),
                                  h.span
                                    .class("truncate text-xs text-ink-muted")
                                    .children(repositoryPath(repository)),
                                ),
                              current &&
                                current.id !== id &&
                                h.span
                                  .class("shrink-0 truncate text-xs text-ink-muted")
                                  .children(`In ${current.name}`),
                            ),
                        );
                    }),
                  ),
                h.p
                  .class("text-ink-muted")
                  .children(
                    "Selecting a repository moves it out of its current group.",
                    pinnedMembers > 0 &&
                      ` ${plural(pinnedMembers, "pinned repository", "pinned repositories")} will stay in Pinned until you unpin ${pinnedMembers === 1 ? "it" : "them"}.`,
                  ),
              ),
              h.p.attr("role", "status").class("text-danger").children(error),
              h.div.class("flex flex-wrap justify-end gap-3").children(
                Button(h, { onPress: Message.Closed(), disabled: saving }).children("Cancel"),
                Button(h, {
                  tone: "primary",
                  type: "submit",
                  disabled: saving || layout === null,
                }).children(saving ? "Saving…" : creating ? "Create group" : "Save"),
              ),
            ),
        ],
      });
    },
  })
  .pipe(Component.provide(SaveGroup.layer));
