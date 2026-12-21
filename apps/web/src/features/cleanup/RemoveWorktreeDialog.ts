import { Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { TriangleAlert } from "lucide";

import { CurrentSession, type SessionState } from "#/rpc/SessionService.ts";
import { formatBytes } from "#/ui/formatBytes.ts";
import { Icon } from "#/ui/Icon.ts";
import { plural } from "#/ui/plural.ts";
import { Machine, machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { InspectionResult, type WorktreeInspection } from "@fleetfrog/protocol/domain/trash";

import { ActionEvents, formMessages, ready, submission } from "../actions/ActionForm.ts";
import { ChangesChoice, ChangesHandling, discardOption } from "../actions/ChangesChoice.ts";
import { StartBatch, startBatch } from "../actions/StartBatch.ts";
import { StashPopInstructions } from "../actions/StashPopInstructions.ts";
import { InspectCheckout } from "./InspectCheckout.ts";
import { InspectionForm } from "./InspectionForm.ts";
import { nestedRepositoryWarning, worktreeInspectionFrom } from "./worktreeInspection.ts";

import type { AsyncResult } from "effect/reactivity";

const Props = Schema.Struct({
  machine: Machine,
  mainPath: Schema.String,
  worktree: Schema.String,
});

const Message = UiSchema.TaggedEnum({
  ...formMessages,
  ChangedHandling: { handling: ChangesHandling },
  Inspected: { result: InspectionResult },
});

const Model = Schema.Struct({
  ...submission,
  handling: ChangesHandling,
  result: Schema.NullOr(InspectionResult),
});

function keptWork(inspection: WorktreeInspection) {
  const lines: Array<string> = [];
  const { unreachableCommits, locked } = inspection;

  if (unreachableCommits > 0) {
    lines.push(
      `The ${plural(unreachableCommits, "commit")} only its detached HEAD holds ${unreachableCommits === 1 ? "goes" : "go"} to the Trash, as a branch you can restore.`,
    );
  }

  if (locked !== null) {
    lines.push(
      locked === ""
        ? "It's locked against removal, and removing it unlocks it."
        : `It's locked against removal (“${locked}”), and removing it unlocks it.`,
    );
  }

  return lines;
}

function changesSummary({ changedFiles, untrackedFiles }: WorktreeInspection) {
  const parts = [
    changedFiles > 0 && plural(changedFiles, "changed file"),
    untrackedFiles > 0 && plural(untrackedFiles, "untracked file"),
  ].filter((part) => part !== false);

  return `It has ${parts.join(" and ")}.`;
}

function details(
  h: Html.H<typeof Message.Type>,
  props: typeof Props.Type,
  inspection: WorktreeInspection,
  handling: ChangesHandling,
  option: ReturnType<typeof discardOption>,
) {
  const { machine } = props;
  const { missing, ignored, caches, changedFiles, untrackedFiles, branch } = inspection;

  if (missing !== null) {
    return [
      missing.parentMissing
        ? h.p
            .class(
              "flex items-start gap-2 rounded-md border border-changes/40 bg-changes-soft px-3 py-2",
            )
            .children(
              Icon(h, TriangleAlert, "mt-0.5 size-6 text-changes"),
              h.span(
                "Its folder and the folder above it are gone, perhaps on a disk that isn't connected. Removing it only forgets it. If the disk comes back, the folder is still there, but Git no longer treats it as a worktree.",
              ),
            )
        : h.p("Its folder is already gone, so this only removes Git's record of it."),
    ];
  }

  const kept = keptWork(inspection);
  const changes = changedFiles + untrackedFiles > 0;

  return [
    h.p(
      `The folder is deleted from ${machineLabel(machine)}. `,
      branch === null ? "Its HEAD is detached." : `Its branch, ${branch}, stays in the repository.`,
      caches.length > 0 &&
        ` Caches such as ${caches
          .slice(0, 2)
          .map(({ path }) => path)
          .join(" and ")} go too, and tools rebuild them.`,
    ),
    changes && h.p(changesSummary(inspection)),
    changes &&
      ChangesChoice(h, {
        ...option,
        value: handling,
        onChange: (value) => Message.ChangedHandling({ handling: value }),
        stash: [
          "They go into a stash first. ",
          StashPopInstructions(h, { path: "another worktree of this clone", branch }),
        ],
        discard: "They go to the Trash instead of the Stashes list.",
      }),
    kept.length > 0 &&
      h.ul.class("ms-5 list-disc space-y-1").children(kept.map((line) => h.li(line))),
    ignored.total > 0 &&
      h.div.class("rounded-md border border-changes/40 bg-changes-soft px-3 py-2").children(
        h.p
          .class("flex items-center gap-2 font-medium text-changes")
          .children(
            Icon(h, TriangleAlert, "size-6"),
            `${plural(ignored.total, "ignored file or folder", "ignored files or folders")} can't be kept and ${ignored.total === 1 ? "is" : "are"} deleted for good:`,
          ),
        h.ul.class("mt-1 ms-6 list-disc space-y-0.5 break-words").children(
          ignored.items
            .slice(0, 5)
            .map(({ path, sizeBytes }) =>
              h.li(
                h.span.class("font-mono text-[13px]").children(path),
                ` (${formatBytes(sizeBytes)})`,
              ),
            ),
          ignored.total > 5 && h.li(`and ${ignored.total - 5} more`),
        ),
      ),
  ];
}

function review(
  model: typeof Model.Type,
  props: typeof Props.Type,
  session: AsyncResult.AsyncResult<SessionState>,
) {
  const state = model.result === null ? null : worktreeInspectionFrom(model.result);

  const nested = state?._tag === "Ready" ? state.inspection.nestedRepository : null;
  const inspection = state?._tag === "Ready" && nested === null ? state.inspection : null;
  const option = discardOption(session, props.machine);

  const discardChanges =
    model.handling === "Discard" &&
    inspection !== null &&
    inspection.changedFiles + inspection.untrackedFiles > 0;

  return {
    inspection,
    option,
    discardChanges,
    disabled: discardChanges && !option.allowed,
    failure:
      nested !== null
        ? nestedRepositoryWarning(nested)
        : state?._tag === "Failed"
          ? `Couldn't check the worktree: ${state.message}`
          : null,
  };
}

export const RemoveWorktreeDialog = Html.component({
  name: "RemoveWorktreeDialog",
  props: Props,
  model: Model,
  message: Message,
  events: ActionEvents,
  queries: { session: { query: CurrentSession, args: () => ({}) } },
  restore: false,
})
  .make({
    init: ($) =>
      $.set({ ...ready, result: null, handling: "Stash" }).run(
        InspectCheckout.make({
          machineId: $.props.machine.id,
          path: $.props.mainPath,
          worktree: $.props.worktree,
        }).pipe(Command.map((result) => Message.Inspected({ result }))),
      ),
    update: {
      Closed: ($) => $.emit(ActionEvents.Closed()),
      Inspected: ($, { result }) => $.evolve({ result }),
      ChangedHandling: ($, { handling }) => $.evolve({ handling }),
      Submitted: ($) => {
        const { inspection, disabled, discardChanges } = review(
          $.model,
          $.props,
          $.queries.session,
        );

        if ($.model.pending || disabled || inspection === null) {
          return $.model;
        }

        const { machine, mainPath, worktree } = $.props;

        return $.evolve({ pending: true, error: null }).run(
          startBatch({
            _tag: "Targeted",
            runs: [
              {
                machineId: machine.id,
                request: {
                  _tag: "RemoveWorktree",
                  path: mainPath,
                  worktree,
                  fingerprint: inspection.fingerprint,
                  discardChanges,
                  deleteBranch: null,
                },
              },
            ],
          }),
        );
      },
      Started: ($, { batchId }) => $.emit(ActionEvents.Started({ batchId })),
      FailedToConfirm: ($, { error }) => $.evolve({ pending: false, error }),
    },
    view: (h, model) => {
      const { inspection, option, discardChanges, disabled, failure } = review(
        model,
        h.props,
        h.queries.session,
      );

      return InspectionForm(h, {
        ...model,
        title: "Remove this worktree?",
        path: h.props.worktree,
        checking: `Checking the worktree on ${machineLabel(h.props.machine)}…`,
        failure,
        disabled,
        details:
          inspection === null ? null : details(h, h.props, inspection, model.handling, option),
        label: discardChanges ? "Discard changes and remove" : "Remove worktree",
        tone: "danger",
        onClose: Message.Closed(),
        onSubmit: Message.Submitted(),
      });
    },
  })
  .pipe(Component.provide([InspectCheckout.layer, StartBatch.layer]));
