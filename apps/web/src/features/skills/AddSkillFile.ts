import { Effect, Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Upload } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { FileButton } from "#/ui/FileButton.ts";
import { formatBytes } from "#/ui/formatBytes.ts";
import { TextField } from "#/ui/TextField.ts";
import { SkillFilePath, SkillItem, SkillName } from "@fleetfrog/protocol/skills/skillSet";

import { EditOutcome, EditSkill, SkillEdit } from "./changeSkills.ts";
import { editingPlace } from "./listedSkills.ts";
import { largestShownFile } from "./readSkillFile.ts";

const largestAddedFile = largestShownFile;

const Message = UiSchema.TaggedEnum({
  Typed: { path: Schema.String },
  Chose: { file: Schema.NullOr(Schema.instanceOf(File)) },
  Marked: { executable: Schema.Boolean },
  Submitted: {},
  Read: { path: SkillFilePath, contents: Schema.NullOr(Schema.Uint8Array) },
  Finished: { path: SkillFilePath, isEmpty: Schema.Boolean, outcome: EditOutcome },
  Closed: {},
});

const Events = UiSchema.TaggedEnum({ Closed: {} });

const isPath = Schema.is(SkillFilePath);

const readChosen = Command.make(
  "Skills/readChosenFile",
  { args: { path: SkillFilePath, file: Schema.NullOr(Schema.instanceOf(File)) } },
  ({ path, file }) =>
    Effect.tryPromise({
      try: () => file?.arrayBuffer() ?? Promise.resolve(new ArrayBuffer(0)),
      catch: () => "Unread" as const,
    }).pipe(
      Effect.match({
        onSuccess: (buffer) => Message.Read({ path, contents: new Uint8Array(buffer) }),
        onFailure: () => Message.Read({ path, contents: null }),
      }),
    ),
);

export const AddSkillFile = Html.component({
  name: "AddSkillFile",
  props: Schema.Struct({ owner: Schema.String, name: SkillName, item: SkillItem }),
  model: Schema.Struct({
    path: Schema.String,
    file: Schema.NullOr(Schema.instanceOf(File)),
    executable: Schema.Boolean,
    pathProblem: Schema.NullOr(Schema.String),
    problem: Schema.NullOr(Schema.String),
    reading: Schema.Boolean,
  }),
  message: Message,
  events: Events,
})
  .make({
    init: () => ({
      path: "",
      file: null,
      executable: false,
      pathProblem: null,
      problem: null,
      reading: false,
    }),
    update: {
      Typed: ($, { path }) => $.evolve({ path, pathProblem: null, problem: null }),
      Chose: ($, { file }) =>
        file !== null && file.size > largestAddedFile
          ? $.evolve({
              file: null,
              problem: `${file.name} is too large. Files added here can be up to ${formatBytes(largestAddedFile)}.`,
            })
          : $.evolve({
              file,
              problem: null,
              path: (path) => (path.trim() === "" && file ? file.name : path),
            }),
      Marked: ($, { executable }) => $.evolve({ executable }),
      Submitted: ($) => {
        const path = $.model.path.trim();
        const key = path.toLowerCase();
        const taken = $.props.item.files.some((file) => file.path.toLowerCase() === key);

        if (!isPath(path) || taken) {
          return $.evolve({
            pathProblem: taken
              ? "There’s already a file at this path."
              : "Use a path inside the skill, such as scripts/check.sh.",
          });
        }

        return $.evolve({ reading: true }).run(readChosen.make({ path, file: $.model.file }));
      },
      Read: ($, { path, contents }) => {
        const { owner, name } = $.props;

        return contents === null
          ? $.evolve({ reading: false, problem: "Couldn’t read the file. Choose it again." })
          : $.evolve({ reading: false, problem: null }).run(
              Command.map(
                EditSkill.make({
                  owner,
                  name,
                  edit: SkillEdit.Write({
                    path,
                    contents,
                    base: null,
                    executable: $.model.executable,
                  }),
                }),
                (outcome) =>
                  Message.Finished({ path, isEmpty: contents.byteLength === 0, outcome }),
              ).pipe(Command.afterRefetch("5 seconds")),
            );
      },
      Finished: ($, { path, isEmpty, outcome }) =>
        EditOutcome.match(outcome, {
          Saved: () =>
            $.emit(Events.Closed()).run(
              Router.push(
                AppRoute,
                isEmpty
                  ? AppRoute.SkillEdit(editingPlace($.props.name, path))
                  : AppRoute.Skill({ params: { name: $.props.name }, search: { file: path } }),
              ).pipe(Command.asNoop),
            ),
          Overtaken: () => $.evolve({ pathProblem: "There’s already a file at this path." }),
          Failed: ({ message }) => $.evolve({ problem: message }),
        }),
      Closed: ($) => $.emit(Events.Closed()),
    },
    view: (h, { path, file, executable, pathProblem, problem, reading }) => {
      const busy = reading || h.isRunning(EditSkill);

      return Dialog(h, {
        key: "add-file",
        title: `Add a file to ${h.props.name}`,
        editor: true,
        open: true,
        onClose: Message.Closed(),
        dismissible: !busy,
        content: [
          h.form
            .attr("novalidate", "")
            .on("submit", () => (busy ? undefined : Message.Submitted()), {
              preventDefault: true,
            })
            .class("space-y-4 text-sm")
            .children(
              TextField(h, {
                label: "Path in the skill",
                name: "path",
                value: path,
                hint: "Such as scripts/check.sh or references/style.md.",
                error: pathProblem ?? undefined,
                element: h.input.attrs({ autocomplete: "off", autofocus: "", spellcheck: "false" }),
                onUpdate: (value) => Message.Typed({ path: value }),
              }),
              h.div.class("space-y-1.5").children(
                h.div.class("flex flex-wrap items-center gap-x-3 gap-y-2").children(
                  FileButton(h, {
                    label: file ? "Choose another file" : "Choose a file",
                    icon: Upload,
                    disabled: busy,
                    onChoose: ([chosen]) => Message.Chose({ file: chosen ?? null }),
                  }),
                  file &&
                    h.p
                      .attr("role", "status")
                      .class("min-w-0 truncate")
                      .children(`${file.name} · ${formatBytes(file.size)}`),
                  file &&
                    Button(h, {
                      size: "compact",
                      tone: "quiet",
                      disabled: busy,
                      onPress: Message.Chose({ file: null }),
                    }).children("Start empty instead"),
                ),
                h.p
                  .class("text-[0.8125rem] text-ink-muted")
                  .children(
                    `Up to ${formatBytes(largestAddedFile)}. Without a file, it starts empty and opens for you to write.`,
                  ),
              ),
              h.label.class("flex min-h-9 items-start gap-2.5").children(
                h.input
                  .attrs({ type: "checkbox", name: "executable" })
                  .checked(executable)
                  .on("change", ({ checked }) => Message.Marked({ executable: checked }))
                  .class("mt-0.5 size-4 cursor-pointer accent-accent"),
                h.span.children(
                  "Agents can run this file",
                  h.span
                    .class("block text-[0.8125rem] text-ink-muted")
                    .children("Machines install it as executable."),
                ),
              ),
              problem !== null && h.p.attr("role", "alert").class("text-danger").children(problem),
              h.div
                .class("flex flex-wrap justify-end gap-2")
                .children(
                  Button(h, { disabled: busy, onPress: Message.Closed() }).children("Cancel"),
                  Button(h, { tone: "primary", type: "submit", disabled: busy }).children(
                    busy ? "Adding…" : "Add to draft",
                  ),
                ),
            ),
        ],
      });
    },
  })
  .pipe(Component.provide(EditSkill.layer));
