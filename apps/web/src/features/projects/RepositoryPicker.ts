import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Checklist } from "#/ui/Checklist.ts";
import { ProjectCommand } from "@fleetfrog/protocol/projects";

import { cancelButton } from "./cancelButton.ts";
import { editorProps, EditorEvents, Submission, primary } from "./directoryModel.ts";

const Message = UiSchema.TaggedEnum({
  SearchedRepos: { text: Schema.String },
  Checked: { key: Schema.String, checked: Schema.Boolean },
  SubmittedLinks: {},
  Cancelled: {},
});

const validKey = Schema.is(ProjectCommand.cases.Link.fields.key);
const remotePrefix = /^remote:/u;

export const RepositoryPicker = Html.component({
  name: "RepositoryPicker",
  props: Schema.Struct({ ...editorProps, projectId: Schema.String }),
  model: Schema.Struct({ repoFilter: Schema.String, selected: Schema.Array(Schema.String) }),
  message: Message,
  events: EditorEvents,
}).make({
  init: () => ({ repoFilter: "", selected: [] }),
  update: {
    Cancelled: ($) => $.emit(EditorEvents.Cancelled()),
    SearchedRepos: ($, { text }) => $.evolve({ repoFilter: text }),
    Checked: ($, { key, checked }) => {
      const selected = checked
        ? [...$.model.selected, key]
        : $.model.selected.filter((item) => item !== key);

      return $.evolve({ selected }).emit(EditorEvents.ChangedDraft({ dirty: selected.length > 0 }));
    },
    SubmittedLinks: ($) =>
      $.emit(EditorEvents.Submitted({ submission: Submission.Links({ keys: $.model.selected }) })),
  },
  view: (h, model) => {
    const { snapshot, blocked, projectId } = h.props;
    const project = snapshot?.projects.find((p) => p.projectId === projectId);

    if (!snapshot || !project) {
      return h.div();
    }

    const linked = new Set(project.links.map((link) => link.key));
    const candidates = snapshot.repositories.filter((item) => !linked.has(item.key));
    const selected = new Set(model.selected);

    const unavailable = model.selected.filter(
      (key) => !candidates.some((item) => item.key === key),
    );

    const filter = model.repoFilter.trim().toLowerCase();

    const choices = [
      ...candidates.filter((item) => (item.label + " " + item.key).toLowerCase().includes(filter)),
      ...unavailable.map((key) => ({ key, label: "Unavailable" })),
    ];

    return h.form
      .class("mx-auto grid w-full max-w-xl gap-5 text-left")
      .on("submit", Message.SubmittedLinks())
      .children(
        h.fieldset.class("min-w-0 space-y-2").children(
          h.legend
            .class("font-semibold")
            .children("Repos · " + String(selected.size) + " selected"),
          Checklist(h, {
            searchLabel: "Search repos",
            search: model.repoFilter,
            onSearch: (text) => Message.SearchedRepos({ text }),
            total: candidates.length + unavailable.length,
            emptyText: filter
              ? "No matching repos."
              : snapshot.repositories.length
                ? "All available repos are linked."
                : "Scan a machine to find repos.",
            items: choices.map(({ label, key }) => ({
              key,
              checked: selected.has(key),
              disabled: blocked || !validKey(key),
              onCheck: (checked) => Message.Checked({ key, checked }),
              content: [
                h.span
                  .class("min-w-0 font-medium wrap-anywhere")
                  .children(
                    label,
                    !validKey(key) && " · Unsupported repo key",
                    h.span
                      .class("block text-xs font-normal text-ink-muted")
                      .children(key.replace(remotePrefix, "")),
                  ),
              ],
            })),
          }),
          unavailable.length > 0 &&
            h.p.attr("role", "alert").children("Deselect unavailable repos to continue."),
        ),
        h.div.class("flex gap-2").children(
          h.button
            .class(primary)
            .attr("type", "submit")
            .disabled(blocked || !selected.size || Boolean(unavailable.length))
            .children("Link repos"),
          cancelButton(h, { blocked, cancelled: Message.Cancelled() }),
        ),
      );
  },
});
