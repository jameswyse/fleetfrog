import { Effect, Layer, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { Hub } from "#/rpc/Hub.ts";
import { SaveState } from "#/ui/SaveState.ts";
import { machineAllows } from "@fleetfrog/protocol/domain/actionAvailability";
import { checkArchiveFolder } from "@fleetfrog/protocol/domain/archiveFolder";
import { Machine } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import {
  saveFolder,
  CreateFolder,
  FolderAttempt,
  FolderCreation,
  Creation,
} from "./CreateFolder.ts";
import { afterReport, latest } from "./submittedValues.ts";

function folderProblem(folder: string, machine: Machine) {
  const check = checkArchiveFolder({
    folder,
    home: machine.info.homeDirectory,
    roots: machine.discoveryRoots.map(({ path }) => path),
  });

  if (check._tag === "NotAbsolute") {
    return "Enter a full path, or one starting with ~.";
  }

  if (check._tag === "Hidden") {
    return "Choose a folder that isn't hidden, so it stays easy to find.";
  }

  return check._tag === "ContainsRepositoryFolder"
    ? `It holds ${check.root}, one of this machine's repository folders. Choose a folder inside it or elsewhere.`
    : null;
}

const input = Html.ref("archive", "input");

const ArchiveMessage = UiSchema.TaggedEnum({
  ChangedFolder: { value: Schema.String },
  PressedEnter: {},
  LeftFolder: {},
  ReceivedFolder: { unchanged: Schema.Boolean },
  FinishedSaving: { state: SaveState, creating: Schema.NullOr(FolderAttempt) },
  RequestedCreation: {},
  FinishedCreation: FolderCreation.fields,
});

class SaveArchive extends Command.Service<SaveArchive>()("web/SaveArchive", {
  args: {
    machineId: MachineId,
    folder: Schema.NullOr(Schema.String),
    create: Schema.NullOr(FolderAttempt),
  },
  success: ArchiveMessage,
  stream: true,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ machineId, folder, create }) =>
          saveFolder(
            hub,
            machineId,
            (client) => client.SetArchiveFolder({ machineId, folder }),
            create,
          ),
    ),
  );
}

export const ArchiveFolderField = Html.component({
  name: "ArchiveFolderField",
  props: Schema.Struct({ machine: Machine, id: Schema.String, receivedAt: Schema.DateTimeUtc }),
  events: SaveState,
  model: Schema.Struct({
    draft: Schema.NullOr(Schema.String),
    submitted: Schema.Array(Schema.String),
    problem: Schema.NullOr(Schema.String),
    saving: Schema.Boolean,
    attempt: Schema.Int,
    creation: Schema.NullOr(FolderCreation),
  }),
  message: ArchiveMessage,
})
  .make({
    init: () => ({
      draft: null,
      attempt: 0,
      submitted: [],
      problem: null,
      saving: false,
      creation: null,
    }),
    onPropsChange: ({ machine }, prev) =>
      ArchiveMessage.ReceivedFolder({
        unchanged: machine.archiveFolder === prev.machine.archiveFolder,
      }),
    update: ($, message) => {
      const { machine } = $.props;
      const machineId = machine.id;
      const attempt = $.model.attempt + 1;

      const present = (path: string) =>
        machine.archiveFolder === path && machine.archiveFolderStatus === "Folder";

      const create = (path: string) =>
        $.evolve({ attempt, creation: { path, attempt, creation: Creation.Creating() } }).run(
          Command.map(
            CreateFolder.make({ machineId, path, attempt }),
            ArchiveMessage.FinishedCreation,
          ),
        );

      return ArchiveMessage.match(message, {
        ChangedFolder: ({ value }) => $.evolve({ draft: value }),
        ReceivedFolder: (report) =>
          $.evolve({
            creation: $.model.creation && present($.model.creation.path) ? null : $.model.creation,
            submitted: afterReport($.model.submitted, machine.archiveFolder ?? "", {
              unchanged: report.unchanged,
              pending: $.model.saving ? 1 : 0,
            }),
          }),
        PressedEnter: () => $.run(HtmlCommand.blur(input, () => Component.noop)),
        LeftFolder: () => {
          if ($.model.draft === null || $.model.saving) {
            return $.model;
          }

          const folder = $.model.draft.trim() || null;
          const problem = folder === null ? null : folderProblem(folder, machine);

          if (problem !== null) {
            return $.evolve({ problem });
          }

          if ((folder ?? "") === latest($.model.submitted, machine.archiveFolder ?? "")) {
            return $.evolve({ problem: null, draft: null });
          }

          return $.evolve({
            saving: true,
            attempt,
            draft: null,
            submitted: [...$.model.submitted, folder ?? ""],
            problem: null,
            creation: null,
          })
            .emit(SaveState.Saving())
            .run(
              SaveArchive.make({
                machineId,
                folder,
                create:
                  folder !== null && machineAllows(machine, "cleanup")
                    ? { path: folder, attempt }
                    : null,
              }),
            );
        },
        FinishedSaving: ({ state, creating }) =>
          $.evolve({
            saving: false,
            creation:
              creating === null || present(creating.path)
                ? null
                : { ...creating, creation: Creation.Creating() },
            ...(state._tag === "Failed" && {
              draft: $.model.submitted.at(-1) ?? null,
              submitted: $.model.submitted.slice(0, -1),
            }),
          }).emit(state),
        RequestedCreation: () =>
          machine.archiveFolder && machineAllows(machine, "cleanup")
            ? create(machine.archiveFolder)
            : $.model,
        FinishedCreation: ({ path, attempt: completed, creation }) =>
          $.model.creation?.attempt === completed
            ? $.evolve({ creation: { path, attempt: completed, creation } })
            : $.model,
      });
    },
    view: (h, model) => {
      const { machine, id } = h.props;
      const { archiveFolder: folder, archiveFolderStatus: status } = machine;
      const savedProblem = folder === null ? null : folderProblem(folder, machine);
      const creation = model.creation?.path === folder ? model.creation.creation : null;
      const pending = status !== "Folder" && creation !== null && creation._tag !== "Failed";
      const missing = !model.saving && folder !== null && status === "Missing" && !pending;

      return h.div.class("w-full").children(
        h.input
          .ref(input)
          .attrs({
            id,
            type: "text",
            spellcheck: "false",
            autocomplete: "off",
            placeholder: "Archiving is off",
            "aria-describedby": id + "-description " + id + "-status",
            "aria-invalid": model.problem ? "true" : undefined,
          })
          .value(model.draft ?? latest(model.submitted, folder ?? ""))
          .disabled(model.saving)
          .on("input", ({ value }) => ArchiveMessage.ChangedFolder({ value }))
          .on("blur", ArchiveMessage.LeftFolder())
          .on("keydown", ({ key, composing }) =>
            key === "Enter" && !composing ? ArchiveMessage.PressedEnter() : undefined,
          )
          .class(
            "min-h-9 w-full max-w-md rounded-md border border-line bg-canvas px-2.5 font-mono text-sm aria-invalid:border-danger",
          ),
        h.div
          .attrs({ id: id + "-status", role: "status" })
          .class("mt-2 text-sm empty:hidden")
          .children(
            model.problem !== null
              ? h.p.class("text-danger").children(model.problem)
              : [
                  savedProblem !== null &&
                    h.p
                      .class("text-changes")
                      .children(
                        savedProblem +
                          " Until then the agent ignores it, and archived checkouts inside it show up on the Repos page again.",
                      ),
                  creation?._tag === "Failed" &&
                    h.p.class("text-danger").children(creation.message),
                  pending &&
                    h.p
                      .class("text-ink-muted")
                      .children(creation._tag === "Creating" ? "Creating the folder…" : "Created"),
                  status === "Unavailable" && h.p.class("text-changes").children("Unavailable"),
                  missing &&
                    h.p
                      .class("flex flex-wrap items-center gap-x-2 text-changes")
                      .children(
                        "It doesn't exist on this machine yet.",
                        machineAllows(machine, "cleanup") &&
                          h.button
                            .attr("type", "button")
                            .on("click", ArchiveMessage.RequestedCreation())
                            .class(
                              "rounded-md px-2 py-1 text-xs text-accent-text hover:bg-surface-raised",
                            )
                            .children("Create it"),
                      ),
                  folder !== null &&
                    status === "NotFolder" &&
                    h.p
                      .class("text-changes")
                      .children("Something other than a folder is at this path."),
                ],
          ),
      );
    },
  })
  .pipe(Component.provide(Layer.merge(SaveArchive.layer, CreateFolder.layer)));
