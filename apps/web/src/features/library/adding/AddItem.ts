import { Redacted, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { FilePlus2, X } from "lucide";

import { loadedValue } from "#/rpc/keepLoaded.ts";
import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { FileButton } from "#/ui/FileButton.ts";
import { formatBytes } from "#/ui/formatBytes.ts";
import { Icon } from "#/ui/Icon.ts";
import { plural } from "#/ui/plural.ts";
import { Select } from "#/ui/Select.ts";
import { LibrarySave, longestTitle } from "@fleetfrog/protocol/library/libraryItem";

import {
  chosenFolder,
  FolderChoice,
  folderField,
  foldersIn,
  noFolder,
} from "../folders/folderField.ts";
import { CountItems } from "../libraryQueries.ts";
import { describeProblems, titleFrom, whyNotReady } from "./chosenFiles.ts";
import { Upload, UploadItem } from "./UploadItem.ts";

const { save: Id } = LibrarySave.fields;
const Files = Schema.Array(Schema.File);

const Message = UiSchema.TaggedEnum({
  ChoseFiles: { files: Files },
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

const totalSize = (files: readonly File[]) => files.reduce((sum, { size }) => sum + size, 0);

function describeProgress(upload: { sent: number; size: number; interrupted: boolean }) {
  const { sent, size, interrupted } = upload;

  if (interrupted) {
    return interruption;
  }

  return sent >= size ? "Saving…" : `${formatBytes(sent)} of ${formatBytes(size)} uploaded`;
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
    files: Files,
    over: Schema.Boolean,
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
      over: false,
      title: null,
      project: saving._tag === "New" ? saving.project : null,
      folder: noFolder,
      sent: null,
      interrupted: false,
      problem: null,
    }),
    update: {
      ChoseFiles: ($, { files }) =>
        $.model.sent === null
          ? $.evolve({
              files: [...$.model.files, ...files],
              over: false,
              problem: null,
            })
          : $.model,
      Hovered: ($, { over }) => $.evolve({ over }),
      RemovedFile: ($, { position }) =>
        $.evolve({ files: (files) => files.toSpliced(position, 1), problem: null }),
      Named: ($, { title }) => $.evolve({ title }),
      ChoseProject: ($, { project }) => $.evolve({ project, folder: noFolder }),
      ChoseFolder: ($, { folder }) => $.evolve({ folder }),
      Submitted: ($) => {
        const { files, sent } = $.model;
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
            title: ($.model.title ?? titleFrom(files)).trim(),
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
    view: (h, { files, over, title, project, folder, sent, interrupted, problem }) => {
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
        .on("drop", (dropped) => Message.ChoseFiles({ files: dropped.files }))
        .class(
          "flex flex-col items-center gap-2 rounded-lg border border-dashed px-4 py-5 text-center " +
            (over ? "border-accent bg-accent-soft" : "border-ink-muted/50 bg-canvas"),
        )
        .children(
          FileButton(h, {
            label: "Choose files",
            icon: FilePlus2,
            multiple: true,
            describedBy: missing ? "add-item-limit add-item-problem" : "add-item-limit",
            invalid: missing,
            input: chooser,
            disabled: uploading,
            onChoose: (chosen) => Message.ChoseFiles({ files: chosen }),
          }),
          h.p
            .attr("id", "add-item-limit")
            .class("text-[0.8125rem] text-ink-muted")
            .children(
              h.span.class("pointer-coarse:hidden").children("Or drop them here. "),
              saving._tag === "Version" &&
                saving.severalFiles &&
                "Include the files that haven’t changed. ",
              largest !== null && `Each file can be up to ${formatBytes(largest)}.`,
            ),
        );

      const list = h.ul
        .key("files")
        .attr("aria-label", "Selected files")
        .class("max-h-52 divide-y divide-line overflow-y-auto rounded-lg border border-line")
        .children(
          files.map((file, position) => {
            const refused = refusals[position];

            return h.li
              .key(String(position))
              .class("flex min-h-10 items-center gap-3 ps-3 pe-1")
              .children(
                h.div
                  .class("min-w-0 flex-1 py-1.5")
                  .children(
                    h.p
                      .attrs({ dir: "auto", title: file.name })
                      .class("truncate")
                      .children(file.name),
                    refused && h.p.class("text-[0.8125rem] text-danger").children(refused),
                  ),
                h.span
                  .class("shrink-0 text-[0.8125rem] text-ink-muted tabular-nums")
                  .children(formatBytes(file.size)),
                h.button
                  .attrs({ type: "button", "aria-label": `Remove ${file.name}`, title: "Remove" })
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
        const chosen = offered(project, projects);
        const folders = foldersIn(loadedValue(h.queries.counts), chosen);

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
                .value(title ?? titleFrom(files))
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
              uploading &&
                (interrupted ? interruption : `Uploading ${plural(files.length, "file")}.`),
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
            : problem !== null &&
                h.p
                  .key("problem")
                  .attrs({ id: "add-item-problem", role: "alert" })
                  .class("text-danger")
                  .children(problem),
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
              saving._tag === "Version" &&
                saving.inFolders &&
                h.p
                  .key("folders")
                  .class("rounded-md bg-changes-soft px-4 py-2 text-changes")
                  .children(
                    "This item has files in folders, which uploading here doesn’t keep. Ask an agent to add the version instead.",
                  ),
              picker,
              files.length > 0 && list,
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
