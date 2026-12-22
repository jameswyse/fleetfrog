import { Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { UiSchema, Component } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { Select } from "#/ui/Select.ts";
import { ProjectCommand } from "@fleetfrog/protocol/projects";

import { cancelButton } from "./cancelButton.ts";
import { editorProps, EditorEvents, Submission, input, primary, Page } from "./directoryModel.ts";
import { linkMessages, remove } from "./linkControls.ts";
import { visibleSpaces } from "./projectLabels.ts";

const Message = UiSchema.TaggedEnum({
  ...linkMessages,
  Picked: { key: Schema.String },
  Titled: { title: Schema.String },
  Described: { purpose: Schema.String },
});

const repository = Html.ref("Repository", "select");
const focusRepository = HtmlCommand.focus(repository, () => Component.noop);
const validKey = Schema.is(ProjectCommand.cases.Link.fields.key);

export const RepositoryEditor = Html.component({
  name: "RepositoryEditor",
  props: Schema.Struct({ ...editorProps, projectId: Schema.String, page: Page.cases.Repository }),
  model: Schema.Struct({
    key: Schema.String,
    title: Schema.String,
    purpose: Schema.String,
    confirm: Schema.Boolean,
  }),
  message: Message,
  events: EditorEvents,
  restore: false,
}).make({
  init: ($) => {
    const { key, title, purpose } = $.props.page;

    return $.set({ key, title, purpose, confirm: false }).run(focusRepository);
  },
  update: {
    ChangedConfirmation: ($, { confirm }) => $.evolve({ confirm }),
    Cancelled: ($) => $.emit(EditorEvents.Cancelled()),
    Submitted: ($, { command }) =>
      $.emit(EditorEvents.Submitted({ submission: Submission.Project({ command }) })),
    Picked: ($, { key }) => $.evolve({ key, confirm: false }),
    Titled: ($, { title }) => $.evolve({ title, confirm: false }),
    Described: ($, { purpose }) => $.evolve({ purpose, confirm: false }),
  },
  view: (h, model) => {
    const { snapshot, blocked, projectId } = h.props;
    const project = snapshot?.projects.find((p) => p.projectId === projectId);

    if (!snapshot || !project) {
      return h.div();
    }

    const correcting = h.props.page;
    const { key, purpose, title } = model;

    const available = snapshot.repositories.filter(
      (repo) =>
        validKey(repo.key) &&
        !project.links.some((link) => link.key === repo.key && link.linkId !== correcting.linkId),
    );

    const original = project.links.find((link) => link.linkId === correcting.linkId);

    if (original !== undefined && !available.some((repo) => repo.key === original.key)) {
      available.push({
        key: original.key,
        label: original.copies.length === 0 ? "No known copies" : "Archived",
      });
    }

    const unavailable = key !== "" && !available.some((repo) => repo.key === key);

    return h.form
      .class("grid gap-4")
      .on("submit", () => {
        const common = {
          commandId: SecureRandom.uuidV4Unsafe(),
          projectId: project.projectId,
          key,
          title: title.trim(),
          purpose: purpose.trim(),
        };

        return Message.Submitted({
          command: {
            ...common,
            _tag: "Correct",
            linkId: correcting.linkId,
            revision: correcting.revision,
          },
        });
      })
      .children(
        h.label.class("min-w-0 grow basis-56").children(
          "Repository",
          Select(h, {
            className: "mt-1",
            element: h.select
              .ref(repository)
              .attrs({ name: "repository", required: "" })
              .disabled(blocked)
              .value(key)
              .on("change", ({ value }) => Message.Picked({ key: value })),
            children: [
              h.option.attr("value", "").children("Choose a repository"),
              unavailable && h.option.key(key).attr("value", key).children("Unavailable · ", key),
              ...available.map((repo) =>
                h.option
                  .key(repo.key)
                  .attr("value", repo.key)
                  .children(`${repo.label} · ${repo.key}`),
              ),
            ],
          }),
        ),
        h.label.children(
          "Title (optional)",
          h.input
            .class(input)
            .attrs({ name: "title", maxlength: "100", placeholder: "Use repository name" })
            .disabled(blocked)
            .value(title)
            .on("input", ({ value }) => Message.Titled({ title: value })),
        ),
        h.label.class("min-w-0 grow basis-40").children(
          "Purpose (optional)",
          h.input
            .class(input)
            .attrs({ name: "purpose", maxlength: "100" })
            .disabled(blocked)
            .value(purpose)
            .on("input", ({ value }) => Message.Described({ purpose: value })),
        ),
        h.div.class("flex flex-wrap items-center gap-2").children(
          h.button
            .class(primary)
            .attrs({ type: "submit", "aria-disabled": blocked ? "true" : "false" })
            .children("Save link"),
          cancelButton(h, { blocked, cancelled: Message.Cancelled() }),
          original &&
            remove(h, Message, {
              confirm: model.confirm,
              blocked,
              label: "Unlink repository",
              identifier: visibleSpaces(original.key),
              command: () => ({
                _tag: "Unlink",
                projectId: project.projectId,
                commandId: SecureRandom.uuidV4Unsafe(),
                linkId: correcting.linkId,
                revision: correcting.revision,
              }),
            }),
        ),
        unavailable &&
          h.p
            .class("basis-full text-ink-muted")
            .children(
              h.code.children(key),
              " is no longer available. Choose another repository or cancel.",
            ),
      );
  },
});
