import { Equal, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { loadedValue } from "#/rpc/keepLoaded.ts";
import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import {
  focusBack,
  focusTrigger,
  iconPickerBack,
  iconTrigger,
  LazyIconPicker,
  openingIconPicker,
} from "#/ui/LazyIconPicker.ts";
import { PickedIcon } from "#/ui/PickedIcon.ts";
import { Select } from "#/ui/Select.ts";
import { Switch } from "#/ui/TextField.ts";
import { SavedIcon } from "@fleetfrog/protocol/domain/savedIcon";
import { longestDescription, type OrganizeStep } from "@fleetfrog/protocol/library/libraryChanges";
import { EntryCursor } from "@fleetfrog/protocol/library/libraryEntries";
import { LibraryName, longestName } from "@fleetfrog/protocol/library/libraryNames";

import { fileIcon } from "../libraryPicture.ts";
import { Entry, projectFolder } from "./entry.ts";
import { Destination, locationField, missingDestination } from "./location.ts";
import { Change, Organize, Outcome, Confirmation } from "./organize.ts";
import { FolderPage, Folders, OpenEntry } from "./treeQueries.ts";

const Message = UiSchema.TaggedEnum({
  Named: { name: Schema.String },
  Described: { description: Schema.String },
  ToggledIcons: {},
  ChangedIcon: { icon: SavedIcon },
  StartedReading: {},
  RefusedImage: { message: Schema.String },
  Moved: { to: Destination },
  Toggled: { keep: Schema.Boolean },
  Picked: { file: Schema.String },
  Browsed: { folder: Schema.String },
  More: { after: EntryCursor },
  Submitted: {},
  Closed: {},
  Finished: { result: Outcome, combined: Schema.Boolean },
});

export const UndoEdit = Schema.Struct({ change: Schema.String, combined: Schema.Boolean });

const Events = UiSchema.TaggedEnum({ Closed: {}, Saved: { undo: Schema.NullOr(UndoEdit) } });

const field =
  "mt-1.5 block min-h-10 w-full rounded-md border border-line bg-canvas px-2.5 py-2 font-normal";

const editHeading = Html.ref("Edit Library entry", "h2");

const validName = Schema.is(LibraryName);

export const EditEntry = Html.component({
  name: "EditLibraryEntry",
  props: Schema.Struct({
    owner: Schema.String,
    entry: Schema.NullOr(Entry),
    place: Destination,
    initialFolder: Schema.optionalKey(Schema.String),
    projects: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
  }),
  model: Schema.Struct({
    original: Schema.Struct({ entry: Schema.NullOr(Entry), place: Destination }),
    confirmation: Schema.NullOr(Confirmation),
    name: Schema.String,
    description: Schema.String,
    icon: Schema.NullOr(Schema.String),
    picking: Schema.Boolean,
    reading: Schema.Boolean,
    to: Destination,
    file: Schema.String,
    keep: Schema.Boolean,
    inside: Schema.String,
    after: Schema.NullOr(EntryCursor),
    problem: Schema.NullOr(Schema.String),
  }),
  message: Message,
  events: Events,
  queries: {
    folders: { query: Folders, args: ({ props }) => ({ owner: props.owner }) },
    file: {
      query: OpenEntry,
      args: ({ props, model }) => (model.file ? { owner: props.owner, id: model.file } : undefined),
      dropPrevious: true,
    },
    options: {
      query: FolderPage,
      dropPrevious: true,
      args: ({ props, model }) =>
        model.inside
          ? {
              owner: props.owner,
              in: { folder: model.inside },
              sort: { by: "name" as const, descending: false },
              ...(model.after && { after: model.after }),
            }
          : undefined,
    },
  },
})
  .make({
    init: ($) => {
      const { entry, place, initialFolder, owner } = $.props;
      const to = initialFolder ? { folder: initialFolder } : place;

      const edit = $.set({
        original: { entry, place },
        confirmation: null,
        name: entry?.name ?? "",
        description: entry?.description ?? "",
        icon: entry?.icon ?? null,
        picking: false,
        reading: false,
        to,
        file: entry?.folder?.opensTo ?? "",
        keep: entry?.folder?.keepTogether ?? false,
        inside: entry?.folder ? entry.id : "",
        after: null,
        problem: null,
      });

      return entry && initialFolder
        ? edit.run(
            Command.map(
              Organize.make({
                owner,
                previewOnly: true,
                action: Change.Apply({ steps: [{ _tag: "Move", id: entry.id, to }] }),
              }),
              (result) => Message.Finished({ result, combined: false }),
            ),
          )
        : edit;
    },
    update: {
      Named: ($, { name }) => $.evolve({ name, problem: null }),
      Described: ($, { description }) => $.evolve({ description }),
      ToggledIcons: ($) =>
        $.evolve({ picking: !$.model.picking }).run($.model.picking ? focusTrigger : focusBack),
      ChangedIcon: ($, { icon }) => $.evolve({ icon, reading: false, problem: null }),
      StartedReading: ($) => $.evolve({ reading: true, problem: null }),
      RefusedImage: ($, { message }) => $.evolve({ reading: false, problem: message }),
      Moved: ($, { to }) => $.evolve({ to, problem: null, confirmation: null }),
      Picked: ($, { file }) => $.evolve({ file }),
      Toggled: ($, { keep }) => $.evolve({ keep }),
      Browsed: ($, { folder }) => $.evolve({ inside: folder, after: null }),
      More: ($, { after }) => $.evolve({ after }),
      Closed: ($) => $.emit(Events.Closed()),
      Submitted: ($) => {
        const { owner } = $.props;
        const { entry, place } = $.model.original;
        const { to, keep, file, icon } = $.model;
        const name = $.model.name === entry?.name ? entry.name : $.model.name.trim();

        const description =
          $.model.description === entry?.description
            ? entry.description
            : $.model.description.trim();

        if (missingDestination($.props.initialFolder, to, loadedValue($.queries.folders))) {
          return $.evolve({ problem: "Choose an available folder." });
        }

        if ((!entry || (!projectFolder(entry) && name !== entry.name)) && !validName(name)) {
          return $.evolve({ problem: "Enter a name without slashes or line breaks." });
        }

        const steps: OrganizeStep[] = [];

        if (!entry) {
          const id = SecureRandom.uuidV4Unsafe();
          steps.push({
            _tag: "CreateFolder",
            id,
            name,
            in: to,
            keepTogether: keep,
            ...(description && { description }),
          });

          if (icon !== null) {
            steps.push({ _tag: "SetIcon", id, icon });
          }
        } else {
          const id = entry.id;
          const ungroup = entry.folder?.keepTogether && !keep;

          if (ungroup) {
            steps.push({ _tag: "SetFolder", id, keepTogether: false });
          }

          if (!projectFolder(entry)) {
            if (!Equal.equals(place, to)) {
              if (name !== entry.name) {
                const temporaryName = SecureRandom.uuidV4Unsafe();
                steps.push({ _tag: "Rename", id, name: temporaryName });
              }

              steps.push({ _tag: "Move", id, to });
            }

            if (name !== entry.name) {
              steps.push({ _tag: "Rename", id, name });
            }
          }

          if (description !== (entry.description ?? "")) {
            steps.push({ _tag: "Describe", id, description: description || null });
          }

          if (icon !== (entry.icon ?? null)) {
            steps.push({ _tag: "SetIcon", id, icon });
          }

          const group = entry.folder && !entry.folder.keepTogether && keep;

          if (entry.folder && (group || file !== (entry.folder.opensTo ?? ""))) {
            steps.push({
              _tag: "SetFolder",
              id,
              ...(group && { keepTogether: true }),
              ...(file !== (entry.folder.opensTo ?? "") && { opensTo: file || null }),
            });
          }
        }

        const [first, ...rest] = steps;

        return !first
          ? $.emit(Events.Closed())
          : $.evolve({ problem: null }).run(
              Command.map(
                Organize.make({
                  owner,
                  action: Change.Apply({
                    steps: [first, ...rest],
                  }),
                  accepted: $.model.confirmation?.readers ?? [],
                }),
                (result) => Message.Finished({ result, combined: rest.length > 0 }),
              ),
            );
      },
      Finished: ($, { result, combined }) => {
        if (result._tag === "Confirm") {
          return $.evolve({ confirmation: result.readers.length ? result : null });
        }

        return result._tag === "Failed"
          ? $.evolve({ problem: result.problem })
          : $.emit(
              Events.Saved({
                undo:
                  $.model.original.entry && !Equal.equals($.model.original.place, $.model.to)
                    ? { change: result.change, combined }
                    : null,
              }),
            );
      },
    },
    view: (
      h,
      {
        original,
        name,
        description,
        icon,
        picking,
        reading,
        to,
        file,
        keep,
        inside,
        after,
        problem,
        confirmation,
      },
    ) => {
      const { entry, projects } = h.props;
      const folder = !entry || Boolean(entry.folder);
      const saveLabel = entry ? "Save" : "Create folder";
      const fixed = entry && projectFolder(entry);
      const busy = h.isRunning(Organize) || reading;
      const folders = loadedValue(h.queries.folders);
      const missing = missingDestination(h.props.initialFolder, to, folders);
      const list = loadedValue(h.queries.options);
      const selected = loadedValue(h.queries.file)?.entry;
      const map = new Map(folders?.map((f) => [f.id, f]));
      let parent = to && "folder" in to ? map.get(to.folder) : undefined;

      while (parent && !parent.keepTogether && parent.parent) {
        parent = map.get(parent.parent);
      }

      const choices = list?.entries ?? [];
      const next = list?.next;

      const title = entry ? (folder ? "Edit folder" : "Edit file") : "New folder";

      const picker = () => [
        iconPickerBack(h, {
          label: "Back to details",
          onPress: Message.ToggledIcons(),
          disabled: reading,
        }),
        h.p.attr("role", "alert").class("text-sm text-danger empty:hidden").children(problem),
        LazyIconPicker(h, {
          key: "icons",
          props: { icon, fallback: "library", disabled: reading },
          onEmit: {
            ChangedIcon: (changed) => Message.ChangedIcon({ icon: changed.icon }),
            StartedReading: () => Message.StartedReading(),
            RefusedImage: ({ message }) => Message.RefusedImage({ message }),
          },
          fallback: (result) => openingIconPicker(h, result),
        }),
      ];

      const pictureClass = "size-5";

      const picture = () =>
        folder
          ? PickedIcon(h, { key: "icon", icon, fallback: "group", className: pictureClass })
          : fileIcon(h, entry.contents?.kind ?? "file", pictureClass, { key: "icon", icon });

      return Dialog(h, {
        key: "edit",
        ...(h.props.initialFolder && { heading: editHeading }),
        title,
        fill: picking,
        open: true,
        onClose: Message.Closed(),
        dismissible: !busy,
        content: [
          picking &&
            h.div
              .class("relative flex min-h-0 flex-1 flex-col gap-2 short:gap-0")
              .children(picker()),
          !picking &&
            h.form
              .class("space-y-4 text-sm")
              .on("submit", Message.Submitted())
              .children(
                h.div.class("flex items-end gap-2").children(
                  !fixed &&
                    h.button
                      .ref(iconTrigger)
                      .attrs({ type: "button", "aria-label": "Change icon", title: "Change icon" })
                      .disabled(busy)
                      .class(
                        "relative grid size-10 shrink-0 place-items-center rounded-md border border-line bg-canvas text-accent-text after:absolute after:-inset-0.5 hover:bg-fill",
                      )
                      .on("click", Message.ToggledIcons())
                      .children(picture()),
                  h.label.class("block min-w-0 flex-1 font-medium").children(
                    "Name",
                    h.input
                      .attrs({
                        name: "name",
                        required: "",
                        maxlength: String(longestName),
                        dir: "auto",
                        autocomplete: "off",
                        autofocus: fixed || h.props.initialFolder ? undefined : "",
                      })
                      .disabled(Boolean(fixed) || busy)
                      .class(field)
                      .value(name)
                      .on("input", ({ value }) => Message.Named({ name: value })),
                  ),
                ),
                h.label.class("block font-medium").children(
                  "Description",
                  h.textarea
                    .attrs({
                      name: "description",
                      rows: "3",
                      maxlength: String(longestDescription),
                      dir: "auto",
                    })
                    .class(field)
                    .value(description)
                    .on("input", ({ value }) => Message.Described({ description: value })),
                ),
                !fixed &&
                  locationField(h, {
                    folders,
                    projects,
                    value: to,
                    root: folder,
                    ...(entry && { exclude: entry.id }),
                    disabled: busy,
                    onChange: (destination) => Message.Moved({ to: destination }),
                  }),
                entry?.folder &&
                  h.div.class("space-y-2 border-t border-line pt-4").children(
                    h.label.class("block font-medium").children(
                      "Opens to",
                      Select(h, {
                        className: "mt-1.5 font-normal",
                        element: h.select
                          .attr("name", "opens")
                          .value(file)
                          .on("change", ({ value }) =>
                            value.startsWith("folder/")
                              ? Message.Browsed({ folder: value.slice(7) })
                              : Message.Picked({ file: value }),
                          ),
                        children: [
                          h.option.key("list").attr("value", "").children("List of files"),
                          file &&
                            !choices.some((e) => e.id === file) &&
                            h.option
                              .key(file)
                              .attr("value", file)
                              .children(selected?.name ?? "Current file"),
                          ...choices.map((e) =>
                            h.option
                              .key(e.id)
                              .attr("value", e.folder ? "folder/" + e.id : e.id)
                              .children(e.folder ? "Browse " + e.name : e.name),
                          ),
                        ],
                      }),
                    ),
                    (inside !== entry.id || after || next) &&
                      h.div.class("flex gap-3").children(
                        Button(h, {
                          tone: "quiet",
                          onPress: Message.Browsed({ folder: entry.id }),
                        }).children("Start again"),
                        next &&
                          Button(h, {
                            tone: "quiet",
                            onPress: Message.More({ after: next }),
                          }).children("More files"),
                      ),
                  ),
                folder &&
                  !fixed &&
                  (!parent?.keepTogether || keep) &&
                  h.div.class("space-y-1").children(
                    h.div.class("flex items-center justify-between font-medium").children(
                      "Keep together",
                      Switch(h, {
                        label: "Keep together",
                        checked: keep,
                        onToggle: (checked) => Message.Toggled({ keep: checked }),
                      }),
                    ),
                    h.p
                      .class("text-[0.8125rem] text-ink-muted")
                      .children(
                        "Show one result in Recent and search. Save the whole folder together.",
                        keep && " Pages with scripts can read every file in this folder.",
                      ),
                  ),
                missing &&
                  folders &&
                  !problem &&
                  h.p
                    .attr("role", "alert")
                    .class("text-danger")
                    .children("Choose an available folder."),
                confirmation &&
                  !missing &&
                  h.p.attr("role", "status").children(confirmation.message),
                h.p.attr("role", "alert").class("text-danger empty:hidden").children(problem),
                h.div.class("flex justify-end gap-2").children(
                  Button(h, { tone: "quiet", onPress: Message.Closed(), disabled: busy }).children(
                    "Cancel",
                  ),
                  Button(h, {
                    tone: "primary",
                    type: "submit",
                    disabled: busy || Boolean(missing),
                  }).children(
                    confirmation
                      ? "Move and share"
                      : h.props.initialFolder && !Equal.equals(original.place, to)
                        ? "Move"
                        : saveLabel,
                  ),
                ),
              ),
        ],
      });
    },
  })
  .pipe(Component.provide([Folders.layer, FolderPage.layer, OpenEntry.layer, Organize.layer]));
