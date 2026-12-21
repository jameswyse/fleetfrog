import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { ProjectCommand } from "@fleetfrog/protocol/projects";

import { cancelButton } from "./cancelButton.ts";
import { icon as glyph } from "./directoryIcons.ts";
import { editorProps, EditorEvents, Submission, primary } from "./directoryModel.ts";

const Message = UiSchema.TaggedEnum({
  SearchedRepos: { text: Schema.String },
  Checked: { key: Schema.String, checked: Schema.Boolean },
  ConfirmedSearch: {},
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
  restore: false,
}).make({
  init: () => ({ repoFilter: "", selected: [] }),
  update: {
    Cancelled: ($) => $.emit(EditorEvents.Cancelled()),
    SearchedRepos: ($, { text }) => $.evolve({ repoFilter: text }),
    Checked: ($, { key, checked }) =>
      $.evolve({
        selected: checked
          ? [...$.model.selected, key]
          : $.model.selected.filter((item) => item !== key),
      }),
    ConfirmedSearch: ($) => $.model,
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
            .children("Repositories · " + String(selected.size) + " selected"),
          h.label
            .class("flex items-center gap-2 rounded-lg border border-ink-muted bg-surface px-3")
            .children(
              glyph(h, "search"),
              h.input
                .class("min-h-11 min-w-0 flex-1 bg-transparent text-base sm:text-sm")
                .attrs({
                  "aria-label": "Search repositories",
                  type: "search",
                  placeholder: "Search repositories",
                })
                .value(model.repoFilter)
                .on(
                  "keydown",
                  ({ key, composing }) =>
                    key === "Enter" && !composing ? Message.ConfirmedSearch() : undefined,
                  { preventDefault: true },
                )
                .on("input", ({ value }) => Message.SearchedRepos({ text: value })),
            ),

          !choices.length &&
            h.p.children(
              filter
                ? "No matching repositories."
                : snapshot.repositories.length
                  ? "All available repositories are linked."
                  : "Scan a machine to find repositories.",
            ),
          unavailable.length > 0 &&
            h.p.attr("role", "alert").children("Deselect unavailable repositories to continue."),
          h.div
            .class(
              "max-h-[44dvh] divide-y divide-line overflow-y-auto overscroll-contain rounded-lg border border-line bg-surface",
            )
            .children(
              choices.map(({ label, key }) =>
                h.label
                  .key(key)
                  .class(
                    "flex cursor-pointer items-center gap-3 px-4 py-3 has-checked:bg-accent-soft hover:bg-canvas",
                  )
                  .children(
                    h.input
                      .attr("type", "checkbox")
                      .class("size-4 shrink-0 accent-accent")
                      .disabled(blocked || !validKey(key))
                      .checked(selected.has(key))
                      .on("change", ({ checked }) => Message.Checked({ key, checked })),
                    h.span
                      .class("min-w-0 font-medium")
                      .children(
                        label,
                        !validKey(key) && " · Unsupported repository key",
                        h.span
                          .class("block text-xs font-normal text-ink-muted")
                          .children(key.replace(remotePrefix, "")),
                      ),
                  ),
              ),
            ),
        ),
        h.div.class("flex gap-2").children(
          h.button
            .class(primary)
            .attr("type", "submit")
            .disabled(blocked || !selected.size || Boolean(unavailable.length))
            .children("Link repositories"),
          cancelButton(h, { blocked, cancelled: Message.Cancelled() }),
        ),
      );
  },
});
