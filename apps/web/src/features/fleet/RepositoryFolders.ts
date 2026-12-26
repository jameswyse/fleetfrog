import { Effect, Equal, Layer, Schema, Stream } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { Folder, X } from "lucide";

import { Hub } from "#/rpc/Hub.ts";
import { Chip } from "#/ui/Chip.ts";
import { Icon } from "#/ui/Icon.ts";
import { listEntry } from "#/ui/listEntry.ts";
import { plural } from "#/ui/plural.ts";
import { SaveState } from "#/ui/SaveState.ts";
import { expandHome, isWithin } from "@fleetfrog/protocol/domain/cloneDestination";
import {
  changeRoots,
  DiscoveryRootChange,
  Machine,
  type FolderStatus,
} from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import {
  canCreate,
  saveFolder,
  CreateFolder,
  FolderAttempt,
  FolderCreation,
  Creation,
} from "./CreateFolder.ts";
import { afterReport, latest } from "./submittedValues.ts";

interface FolderNote {
  readonly text: string;
  readonly problem: boolean;
}

function folderNote(status: FolderStatus | null | undefined, repositories: number) {
  if (status === undefined || status === null) {
    return { text: "Not checked yet", problem: false } satisfies FolderNote;
  }

  if (status === "Unavailable") {
    return { text: "Drive unavailable", problem: true };
  }

  if (status === "Folder") {
    const text =
      repositories === 0 ? "No repositories" : plural(repositories, "repository", "repositories");

    return { text, problem: false };
  }

  return {
    text: status === "Missing" ? "Not found" : "Not a folder",
    problem: true,
  } satisfies FolderNote;
}

function additionProblem(path: string, paths: ReadonlyArray<string>) {
  if (!path.startsWith("/") && !path.startsWith("~")) {
    return "Enter a full path, or one starting with ~.";
  }

  return paths.includes(path) ? `${path} is already in the list.` : null;
}

const input = Html.ref("new-folder", "input");
const Paths = Schema.Array(Schema.String);

const Model = Schema.Struct({
  draft: Schema.String,
  problem: Schema.NullOr(Schema.String),
  submitted: Schema.Array(Paths),
  saving: Schema.NullOr(DiscoveryRootChange.fields.action),
  attempt: Schema.Int,
  creations: Schema.Record(Schema.String, FolderCreation),
});

export const FolderMessage = UiSchema.TaggedEnum({
  ChangedDraft: { value: Schema.String },
  SubmittedFolder: {},
  RemovedFolder: { path: Schema.String },
  SelectedDefault: { path: Schema.String },
  ReceivedRoots: { unchanged: Schema.Boolean },
  FinishedSaving: {
    state: SaveState,
    added: Schema.NullOr(Schema.String),
    creating: Schema.NullOr(FolderAttempt),
  },
  RequestedCreation: { path: Schema.String },
  FinishedCreation: FolderCreation.fields,
});

export class SaveRoots extends Command.Service<SaveRoots>()("web/SaveRoots", {
  args: {
    machineId: MachineId,
    ...DiscoveryRootChange.fields,
    create: Schema.NullOr(FolderAttempt),
  },
  success: FolderMessage,
  stream: true,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ machineId, action, path, create }) =>
          saveFolder(
            hub,
            machineId,
            (client) => client.SetDiscoveryRoots({ machineId, action, path }),
            create,
          ).pipe(
            Stream.map((result) =>
              result._tag === "FinishedSaving"
                ? FolderMessage.FinishedSaving({ ...result, added: action === "Add" ? path : null })
                : result,
            ),
          ),
    ),
  );
}
const saved = (machine: Machine) => machine.discoveryRoots.map((root) => root.path);

const pathsFor = (machine: Machine, model: typeof Model.Type) =>
  latest(model.submitted, saved(machine));

const Props = Schema.Struct({
  machine: Machine,
  receivedAt: Schema.DateTimeUtc,
  repositoryPaths: Schema.Array(Paths),
});

function row(
  h: Html.H<typeof FolderMessage.Type>,
  model: typeof Model.Type,
  { machine, repositoryPaths }: typeof Props.Type,
  path: string,
  index: number,
) {
  const status = machine.discoveryRoots.find((root) => root.path === path)?.status;
  const folder = expandHome(path, machine.info.homeDirectory);
  const creation = model.creations[path]?.creation;

  const count = repositoryPaths.filter((checkouts) =>
    checkouts.some((checkout) => isWithin(checkout, folder)),
  ).length;

  const note = folderNote(status, count);
  const creating = status !== "Folder" && creation !== undefined && creation._tag !== "Failed";

  return h.li
    .key(path)
    .class("flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1.5 text-sm")
    .children(
      Icon(h, Folder, "size-4 text-ink-muted"),
      h.span
        .class("min-w-0 grow basis-36 max-sm:basis-[calc(100%-1.75rem)]")
        .children(
          h.span.class("block wrap-anywhere font-mono text-[0.8125rem]").children(path),
          creation?._tag === "Failed" &&
            h.span
              .attr("role", "alert")
              .class("block text-xs text-danger")
              .children(creation.message),
        ),
      h.span
        .class(
          "whitespace-nowrap max-xs:whitespace-normal " +
            (note.problem && !creating ? "text-changes" : "text-ink-muted"),
        )
        .children(creating ? (creation._tag === "Creating" ? "Creating…" : "Created") : note.text),
      status === "Missing" &&
        canCreate(machine, "git") &&
        !creating &&
        h.button
          .attrs({ type: "button", "aria-label": "Create " + path })
          .disabled(model.saving !== null)
          .on("click", FolderMessage.RequestedCreation({ path }))
          .class(
            "rounded-md px-2 py-1 text-xs text-accent-text pointer-coarse:min-h-9 hover:bg-surface-raised",
          )
          .children("Create"),
      index === 0
        ? Chip(h, "neutral").children("Default")
        : h.button
            .attrs({ type: "button", "aria-label": "Make " + path + " the default" })
            .disabled(model.saving !== null)
            .on("click", FolderMessage.SelectedDefault({ path }))
            .class(
              "rounded-md px-2 py-1 text-xs text-ink-muted pointer-coarse:min-h-9 hover:bg-surface-raised hover:text-ink",
            )
            .children("Make default"),
      h.button
        .attrs({ type: "button", "aria-label": "Remove " + path, title: "Remove" })
        .disabled(model.saving !== null)
        .on("click", FolderMessage.RemovedFolder({ path }))
        .class(
          "grid size-8 place-items-center rounded-md text-ink-muted hover:bg-surface-raised hover:text-danger",
        )
        .children(Icon(h, X)),
    );
}

export const RepositoryFolders = Html.component({
  name: "RepositoryFolders",
  props: Props,
  model: Model,
  message: FolderMessage,
  events: SaveState,
})
  .make({
    init: () => ({
      draft: "",
      attempt: 0,
      problem: null,
      submitted: [],
      saving: null,
      creations: {},
    }),
    onPropsChange: ({ machine }, prev) =>
      FolderMessage.ReceivedRoots({ unchanged: Equal.equals(saved(machine), saved(prev.machine)) }),
    update: ($, message) => {
      const { machine } = $.props;
      const machineId = machine.id;
      const attempt = $.model.attempt + 1;

      const present = (path: string) =>
        machine.discoveryRoots.some((root) => root.path === path && root.status === "Folder");

      const paths = pathsFor(machine, $.model);

      const update = (action: DiscoveryRootChange["action"], path: string) => {
        if ($.model.saving) {
          return $.model;
        }

        const added = action === "Add" ? path : null;

        const change = $.evolve({
          saving: action,
          submitted:
            action === "MakeDefault"
              ? $.model.submitted
              : [...$.model.submitted, changeRoots(paths, { action, path })],
          attempt,
          problem: null,
          draft: added === null ? $.model.draft : "",
        })
          .emit(SaveState.Saving())
          .run(
            SaveRoots.make({
              machineId,
              action,
              path,
              create: added !== null && canCreate(machine, "git") ? { path: added, attempt } : null,
            }),
          );

        return added === null ? change.run(HtmlCommand.focus(input, () => Component.noop)) : change;
      };

      const create = (path: string) =>
        $.evolve({
          attempt,
          creations: {
            ...$.model.creations,
            [path]: { path, attempt, creation: Creation.Creating() },
          },
        }).run(
          Command.map(
            CreateFolder.make({ machineId, path, attempt }),
            FolderMessage.FinishedCreation,
          ),
        );

      return FolderMessage.match(message, {
        ChangedDraft: ({ value }) => $.evolve({ draft: value, problem: null }),
        ReceivedRoots: (report) =>
          $.evolve({
            creations: Object.fromEntries(
              Object.entries($.model.creations).filter(([path]) => !present(path)),
            ),
            submitted: afterReport($.model.submitted, saved(machine), {
              unchanged: report.unchanged,
              pending: 0,
            }),
          }),
        SubmittedFolder: () => {
          const path = $.model.draft.trim();
          const problem = path === "" ? "Enter a folder to add." : additionProblem(path, paths);

          return problem === null
            ? update("Add", path)
            : $.evolve({ problem }).run(HtmlCommand.focus(input, () => Component.noop));
        },
        RemovedFolder: ({ path }) => update("Remove", path),
        SelectedDefault: ({ path }) => update("MakeDefault", path),
        FinishedSaving: ({ state, added, creating }) => {
          if (state._tag === "Failed") {
            return $.evolve({
              saving: null,
              submitted:
                $.model.saving === "MakeDefault"
                  ? $.model.submitted
                  : $.model.submitted.slice(0, -1),
              draft: $.model.draft || added || "",
            }).emit(state);
          }

          return $.evolve({
            saving: null,
            submitted: Equal.equals(paths, saved(machine)) ? [] : $.model.submitted,
            ...(creating !== null &&
              !present(creating.path) && {
                creations: {
                  ...$.model.creations,
                  [creating.path]: { ...creating, creation: Creation.Creating() },
                },
              }),
          }).emit(state);
        },
        RequestedCreation: ({ path }) =>
          canCreate(machine, "git") && !$.model.saving ? create(path) : $.model,
        FinishedCreation: ({ path, attempt: completed, creation }) =>
          $.model.creations[path]?.attempt === completed
            ? $.evolve({
                creations: { ...$.model.creations, [path]: { path, attempt: completed, creation } },
              })
            : $.model,
      });
    },
    view: (h, model) => {
      const paths = pathsFor(h.props.machine, model);

      return h.div.class("rounded-lg border border-line").children(
        h.ul.class("divide-y divide-line").children(
          paths.length === 0 &&
            h.li
              .class("px-3 py-2.5 text-sm text-ink-muted")
              .children("Add a folder to scan for repositories."),
          paths.map((path, index) => row(h, model, h.props, path, index)),
        ),
        listEntry(h, {
          draft: model.draft,
          problem: model.problem,
          saving: model.saving !== null,
          id: "new-folder-" + h.props.machine.id,
          label: "New repository folder",
          placeholder: "~/Code",
          input: h.input.ref(input),
          onInput: (value) => FolderMessage.ChangedDraft({ value }),
          onSubmit: FolderMessage.SubmittedFolder(),
        }),
      );
    },
  })
  .pipe(Component.provide(Layer.merge(SaveRoots.layer, CreateFolder.layer)));
