import { Option, Redacted, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { Command, Component, Mount, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { FilePlus2, FolderPlus, X } from "lucide";

import { loadedValue } from "#/rpc/keepLoaded.ts";
import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { FileButton } from "#/ui/FileButton.ts";
import { formatBytes } from "#/ui/formatBytes.ts";
import { Icon } from "#/ui/Icon.ts";
import { plural } from "#/ui/plural.ts";
import { Select } from "#/ui/Select.ts";
import { maximumFiles } from "@fleetfrog/protocol/library/libraryFiles";
import { LibrarySave, longestTitle } from "@fleetfrog/protocol/library/libraryItem";

import {
  chosenFolder,
  FolderChoice,
  folderField,
  foldersIn,
  noFolder,
} from "../folders/folderField.ts";
import { CountItems } from "../libraryQueries.ts";
import {
  Choice,
  ChosenFile,
  describeProblems,
  filesFromInput,
  inOrder,
  placeFiles,
  titleFrom,
  tooManyFiles,
  whyNotReady,
} from "./chosenFiles.ts";
import { droppedFiles } from "./droppedFiles.ts";
import { Upload, UploadItem } from "./UploadItem.ts";

const { save: Id } = LibrarySave.fields;

const Message = UiSchema.TaggedEnum({
  Chose: { choice: Choice },
  Dropped: {},
  ReadDrop: { choice: Schema.NullOr(Choice) },
  Hovered: { over: Schema.Boolean },
  RemovedFile: { position: Schema.Int },
  Named: { title: Schema.String },
  ChoseProject: { project: Schema.NullOr(Id) },
  ChoseFolder: { folder: FolderChoice },
  Submitted: {},
  Uploaded: { upload: Upload },
  Closed: {},
});

export const Saving = UiSchema.TaggedEnum({
  New: {
    project: Schema.NullOr(Id),
    projects: Schema.NullOr(Schema.Array(Schema.Struct({ id: Id, name: Schema.String }))),
  },
  Version: {
    item: Id,
    expectedVersion: Schema.Int,
    severalFiles: Schema.Boolean,
    inFolders: Schema.Boolean,
  },
});

const Events = UiSchema.TaggedEnum({ Closed: {}, Added: { item: Id } });

const field =
  "mt-1.5 block min-h-9 w-full rounded-md border border-line bg-canvas px-2.5 text-sm disabled:opacity-60";

const chooser = Html.ref("Library file chooser", "input");

const interruption = "Upload interrupted. Trying again…";
const readingDrop = "Reading what you dropped…";

const totalSize = (files: readonly ChosenFile[]) =>
  files.reduce((sum, { file }) => sum + file.size, 0);

function describeProgress(upload: { sent: number; size: number; interrupted: boolean }) {
  const { sent, size, interrupted } = upload;

  if (interrupted) {
    return interruption;
  }

  return sent >= size ? "Saving…" : `${formatBytes(sent)} of ${formatBytes(size)} uploaded`;
}

function addChoice(
  { files, leftOut, sent }: Choice & { readonly sent: number | null },
  choice: Choice | null,
) {
  if (sent !== null) {
    return {};
  }

  if (choice === null) {
    return { problem: "Couldn’t read what you dropped. Try choosing it instead." };
  }

  const all = [...files, ...choice.files];

  return all.length > maximumFiles
    ? { problem: tooManyFiles }
    : { files: inOrder(all), leftOut: leftOut || choice.leftOut };
}

const offered = (project: string | null, projects: ReadonlyArray<{ readonly id: string }> | null) =>
  projects === null || projects.some(({ id }) => id === project) ? project : null;

export const AddItem = Html.component({
  name: "AddItem",
  props: Schema.Struct({
    owner: Schema.String,
    largest: Schema.NullOr(Schema.Int),
    saving: Saving,
  }),
  model: Schema.Struct({
    files: Schema.Array(ChosenFile),
    leftOut: Schema.Boolean,
    over: Schema.Boolean,
    reading: Schema.Int,
    title: Schema.NullOr(Schema.String),
    project: Schema.NullOr(Id),
    folder: FolderChoice,
    sent: Schema.NullOr(Schema.Int),
    interrupted: Schema.Boolean,
    problem: Schema.NullOr(Schema.String),
  }),
  message: Message,
  events: Events,
  queries: {
    counts: {
      query: CountItems,
      args: ({ props: { owner, saving } }) =>
        saving._tag === "New" ? { owner, text: Redacted.make("") } : undefined,
    },
  },
})
  .make({
    init: ({ props: { saving } }) => ({
      files: [],
      leftOut: false,
      over: false,
      reading: 0,
      title: null,
      project: saving._tag === "New" ? saving.project : null,
      folder: noFolder,
      sent: null,
      interrupted: false,
      problem: null,
    }),
    update: {
      Chose: ($, { choice }) => $.evolve({ problem: null, ...addChoice($.model, choice) }),
      Dropped: ($) => $.evolve({ over: false, reading: $.model.reading + 1, problem: null }),
      ReadDrop: ($, { choice }) =>
        $.evolve({ ...addChoice($.model, choice), reading: $.model.reading - 1 }),
      Hovered: ($, { over }) => $.evolve({ over }),
      RemovedFile: ($, { position }) => {
        const files = $.model.files.toSpliced(position, 1);

        return $.evolve({ files, leftOut: $.model.leftOut && files.length > 0, problem: null });
      },
      Named: ($, { title }) => $.evolve({ title }),
      ChoseProject: ($, { project }) => $.evolve({ project, folder: noFolder }),
      ChoseFolder: ($, { folder }) => $.evolve({ folder }),
      Submitted: ($) => {
        const { sent, reading } = $.model;

        if (reading > 0) {
          return $.model;
        }

        const files = placeFiles($.model.files);
        const { owner, largest, saving } = $.props;
        const [first, ...others] = files;
        const problem = whyNotReady(files, largest);

        if (sent === null && first === undefined) {
          return $.evolve({ problem }).run(HtmlCommand.focus(chooser, () => Component.noop));
        }

        if (sent !== null || first === undefined || problem !== null) {
          return $.evolve({ problem });
        }

        const save = SecureRandom.uuidV4Unsafe();

        const folder = chosenFolder($.model.folder);

        const to = Saving.match(saving, {
          New: ({ projects }) => ({
            _tag: "New" as const,
            title: ($.model.title ?? titleFrom($.model.files)).trim(),
            project: offered($.model.project, projects),
            ...(folder !== null && { folder }),
          }),
          Version: ({ item, expectedVersion }) => ({
            _tag: "Version" as const,
            item,
            expectedVersion,
          }),
        });

        return $.evolve({ sent: 0, problem: null }).run(
          Command.map(UploadItem.make({ owner, save, to, files: [first, ...others] }), (upload) =>
            Message.Uploaded({ upload }),
          ),
        );
      },
      Uploaded: ($, { upload }) =>
        Upload.match(upload, {
          Progressed: ({ sent }) => $.evolve({ sent, interrupted: false }),
          Interrupted: () => $.evolve({ interrupted: true }),
          Finished: ({ item }) => $.emit(Events.Added({ item })),
          Refused: ({ message }) => $.evolve({ sent: null, interrupted: false, problem: message }),
        }),
      Closed: ($) => $.emit(Events.Closed()),
    },
    view: (h, { files: chosen, leftOut, over, reading, title, project, folder, ...upload }) => {
      const { sent, interrupted, problem } = upload;
      const files = placeFiles(chosen);
      const chose = (from: readonly File[]) => Message.Chose({ choice: filesFromInput(from) });
      const { largest, saving } = h.props;
      const action = saving._tag === "New" ? "Save item" : "Add version";
      const uploading = sent !== null;
      const size = totalSize(files);
      const refusals = describeProblems(files, largest);

      const missing = problem !== null && files.length === 0;

      const picker = h.div
        .key("picker")
        .dropTarget({ accepts: ["Files"], dropEffect: "copy" })
        .on("dragenter", Message.Hovered({ over: true }))
        .on("dragleave", Message.Hovered({ over: false }))
        .on("drop", Message.Dropped())
        .onMount(
          droppedFiles().pipe(
            Mount.map((choice) => Message.ReadDrop({ choice: Option.getOrNull(choice) })),
          ),
        )
        .class(
          "flex flex-col items-center gap-2 rounded-lg border border-dashed px-4 py-5 text-center " +
            (over ? "border-accent bg-accent-soft" : "border-ink-muted/50 bg-canvas"),
        )
        .children(
          h.div.class("flex flex-wrap justify-center gap-2").children(
            FileButton(h, {
              label: "Choose files",
              icon: FilePlus2,
              multiple: true,
              describedBy: missing ? "add-item-limit add-item-problem" : "add-item-limit",
              invalid: missing,
              input: chooser,
              disabled: uploading,
              onChoose: chose,
            }),
            FileButton(h, {
              label: "Choose a folder",
              icon: FolderPlus,
              folder: true,
              describedBy: "add-item-limit",
              disabled: uploading,
              onChoose: chose,
            }),
          ),
          h.p
            .attr("id", "add-item-limit")
            .class("text-[0.8125rem] text-ink-muted")
            .children(
              h.span.class("pointer-coarse:hidden").children("Or drop them here. "),
              saving._tag === "Version" &&
                saving.severalFiles &&
                (saving.inFolders
                  ? "Choose the whole folder, with the files that haven’t changed. "
                  : "Include the files that haven’t changed. "),
              largest !== null && `Each file can be up to ${formatBytes(largest)}.`,
            ),
        );

      const list = h.ul
        .key("files")
        .attr("aria-label", "Selected files")
        .class("max-h-52 divide-y divide-line overflow-y-auto rounded-lg border border-line")
        .children(
          files.map(({ path, file }, position) => {
            const refused = refusals[position];

            return h.li
              .key(String(position))
              .class("flex min-h-10 items-center gap-3 ps-3 pe-1")
              .children(
                h.div
                  .class("min-w-0 flex-1 py-1.5")
                  .children(
                    h.p.attrs({ dir: "auto", title: path }).class("truncate").children(path),
                    refused && h.p.class("text-[0.8125rem] text-danger").children(refused),
                  ),
                h.span
                  .class("shrink-0 text-[0.8125rem] text-ink-muted tabular-nums")
                  .children(formatBytes(file.size)),
                h.button
                  .attrs({ type: "button", "aria-label": `Remove ${path}`, title: "Remove" })
                  .disabled(uploading)
                  .on("click", Message.RemovedFile({ position }))
                  .class(
                    "grid size-9 shrink-0 place-items-center rounded-md text-ink-muted hover:bg-surface-raised hover:text-ink disabled:invisible",
                  )
                  .children(Icon(h, X)),
              );
          }),
        );

      const details = ({ projects }: Extract<typeof Saving.Type, { _tag: "New" }>) => {
        const folders = foldersIn(loadedValue(h.queries.counts), offered(project, projects));

        return h.div
          .key("details")
          .class("grid gap-4 sm:grid-cols-2")
          .children(
            h.label.class("font-medium").children(
              "Title",
              h.input
                .attrs({
                  name: "title",
                  required: files.length > 0 ? "" : undefined,
                  maxlength: String(longestTitle),
                  pattern: ".*\\S.*",
                  title: "Include at least one character that isn’t a space.",
                  autocomplete: "off",
                  dir: "auto",
                })
                .value(title ?? titleFrom(chosen))
                .disabled(uploading)
                .on("input", ({ value }) => Message.Named({ title: value }))
                .class(field + " font-normal"),
            ),
            h.label.class("font-medium").children(
              "Project",
              Select(h, {
                className: "mt-1.5 font-normal",
                element: h.select
                  .attr("name", "project")
                  .value(offered(project, projects) ?? "")
                  .disabled(uploading)
                  .on("change", ({ value }) => Message.ChoseProject({ project: value || null })),
                children: [
                  h.option.key("none").attr("value", "").children("No project"),
                  ...(
                    projects ??
                    (project === null ? [] : [{ id: project, name: "Loading projects…" }])
                  ).map(({ id, name }) => h.option.key(id).attr("value", id).children(name)),
                ],
              }),
            ),
            folders.length > 0 &&
              folderField(h, {
                folders,
                choice: folder,
                disabled: uploading,
                onChange: (next) => Message.ChoseFolder({ folder: next }),
              }),
          );
      };

      const progress = h.div
        .key("progress")
        .class("min-h-9 content-center space-y-1.5")
        .children(
          h.p
            .attr("role", "status")
            .class("sr-only")
            .children(
              uploading
                ? interrupted
                  ? interruption
                  : `Uploading ${plural(files.length, "file")}.`
                : reading > 0 && readingDrop,
            ),
          uploading
            ? [
                h.progress
                  .key("bar")
                  .attrs({
                    max: String(Math.max(size, 1)),
                    value: String(sent),
                    "aria-label": "Upload progress",
                  })
                  .class(
                    "block h-1.5 w-full appearance-none overflow-hidden rounded-full bg-line [&::-moz-progress-bar]:bg-accent [&::-webkit-progress-bar]:bg-transparent [&::-webkit-progress-value]:bg-accent",
                  ),
                h.p
                  .key("sent")
                  .class("text-[0.8125rem] text-ink-muted tabular-nums")
                  .children(describeProgress({ sent, size, interrupted })),
              ]
            : problem !== null
              ? h.p
                  .key("problem")
                  .attrs({ id: "add-item-problem", role: "alert" })
                  .class("text-danger")
                  .children(problem)
              : reading > 0 &&
                h.p
                  .key("reading")
                  .attr("aria-hidden", "true")
                  .class("text-[0.8125rem] text-ink-muted")
                  .children(readingDrop),
        );

      return Dialog(h, {
        key: "add-item",
        title: action,
        open: true,
        onClose: Message.Closed(),
        dismissible: !uploading,
        content: [
          h.form
            .on("submit", Message.Submitted())
            .class("space-y-4 text-sm")
            .children(
              picker,
              files.length > 0 && list,
              leftOut &&
                h.p
                  .key("left-out")
                  .class("text-[0.8125rem] text-ink-muted")
                  .children("Hidden files and folders were left out."),
              saving._tag === "New" && details(saving),
              progress,
              h.div.class("flex flex-wrap justify-end gap-2").children(
                Button(h, {
                  tone: "quiet",
                  onPress: Message.Closed(),
                }).children(uploading ? "Cancel upload" : "Cancel"),
                Button(h, {
                  tone: "primary",
                  type: "submit",
                  disabled: uploading,
                  focusableWhenDisabled: true,
                }).children(action),
              ),
            ),
        ],
      });
    },
  })
  .pipe(Component.provide([UploadItem.layer, CountItems.layer]));
