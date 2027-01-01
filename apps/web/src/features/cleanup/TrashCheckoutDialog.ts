import { Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { CircleCheck, TriangleAlert } from "lucide";

import { formatBytes } from "#/ui/formatBytes.ts";
import { Icon } from "#/ui/Icon.ts";
import { plural } from "#/ui/plural.ts";
import { Checkout } from "@fleetfrog/protocol/domain/checkout";
import { Machine, machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { InspectionResult, nothingUnique, type Inspection } from "@fleetfrog/protocol/domain/trash";

import { operationNames } from "../actions/actionCopy.ts";
import { ActionEvents, formMessages, ready, submission } from "../actions/ActionForm.ts";
import { StartBatch, startBatch } from "../actions/StartBatch.ts";
import { brokenClones } from "./borrowingClones.ts";
import { InspectCheckout } from "./InspectCheckout.ts";
import { InspectionForm } from "./InspectionForm.ts";

const Message = UiSchema.TaggedEnum({
  ...formMessages,
  CheckedCaches: { checked: Schema.Boolean },
  CheckedPermanent: { checked: Schema.Boolean },
  Inspected: { result: InspectionResult },
});

const Model = Schema.Struct({
  ...submission,
  result: Schema.NullOr(InspectionResult),
  removeCaches: Schema.Boolean,
  permanently: Schema.Boolean,
});

function uniqueWork(inspection: Inspection) {
  const lines: Array<string> = [];

  if (inspection.remote._tag === "Unreachable") {
    lines.push(
      `Its remotes couldn't be fetched (${inspection.remote.message}), so its commits can't be checked against them`,
    );
  }

  if (inspection.remote._tag === "NoRemote") {
    lines.push("It has no remote, so every commit is only here");
  } else if (inspection.unpushedCommits > 0) {
    const branches = inspection.unpushedBranches
      .map(({ name, commits }) => `${name} (${commits})`)
      .join(", ");

    lines.push(
      `${plural(inspection.unpushedCommits, "commit")} on no remote${branches === "" ? "" : `: ${branches}`}`,
    );
  }

  if (inspection.unpushedTags > 0) {
    lines.push(`${plural(inspection.unpushedTags, "tag")} no remote has`);
  }

  if (inspection.operation !== null) {
    lines.push(`${operationNames[inspection.operation]} that isn't finished`);
  }

  if (inspection.submodules > 0) {
    lines.push(
      `${plural(inspection.submodules, "submodule")}, whose own branches and changes aren't checked`,
    );
  }

  if (inspection.stashes > 0) {
    lines.push(plural(inspection.stashes, "stash", "stashes"));
  }

  if (inspection.changedFiles > 0) {
    lines.push(plural(inspection.changedFiles, "changed file"));
  }

  if (inspection.untrackedFiles > 0) {
    lines.push(plural(inspection.untrackedFiles, "untracked file"));
  }

  if (inspection.ignored.total > 0) {
    const examples = inspection.ignored.items
      .slice(0, 4)
      .map(({ path, sizeBytes }) => `${path} (${formatBytes(sizeBytes)})`)
      .join(", ");

    lines.push(
      `${plural(inspection.ignored.total, "ignored file or folder", "ignored files or folders")} that can't be rebuilt, such as ${examples}`,
    );
  }

  return lines;
}

function safeToDelete(inspection: Inspection) {
  return nothingUnique(inspection) && inspection.linkedWorktrees === 0;
}

function details(
  h: Html.H<typeof Message.Type>,
  machine: string,
  inspection: Inspection,
  model: typeof Model.Type,
) {
  const lines = uniqueWork(inspection);
  const { linkedWorktrees: worktrees, brokenWorktrees, deletionProblem, caches } = inspection;
  const { borrowingClones } = inspection;
  const safe = safeToDelete(inspection);
  const cacheBytes = caches.reduce((total, { sizeBytes }) => total + sizeBytes, 0);
  const deleting = model.permanently;
  const checkbox = "mt-0.5 size-4 shrink-0 accent-accent";

  return [
    lines.length === 0
      ? safe &&
        deletionProblem === null &&
        h.p
          .class(
            "flex items-start gap-2 rounded-md border border-clean/30 bg-clean/10 px-3 py-2 text-clean",
          )
          .children(
            Icon(h, CircleCheck, "mt-0.5 size-6"),
            "Everything here is on its remote or can be rebuilt.",
          )
      : h.div
          .class("rounded-md border border-changes/40 bg-changes-soft px-3 py-2")
          .children(
            h.p
              .class("flex items-center gap-2 font-medium text-changes")
              .children(Icon(h, TriangleAlert, "size-6"), `Only ${machine} has:`),
            h.ul
              .class("mt-1 ms-6 list-disc space-y-0.5 break-words")
              .children(lines.map((line) => h.li(line))),
          ),
    borrowingClones &&
      h.p
        .class(
          "flex items-start gap-2 rounded-md border border-changes/40 bg-changes-soft px-3 py-2 text-changes",
        )
        .children(
          Icon(h, TriangleAlert, "mt-0.5 size-6"),
          h.span
            .class("min-w-0 wrap-anywhere")
            .children(brokenClones(borrowingClones, deleting ? "Delete" : "Trash")),
        ),
    h.p
      .class("text-ink-muted")
      .children(
        `It takes up ${formatBytes(inspection.sizeBytes)}${cacheBytes > 0 ? `, including ${formatBytes(cacheBytes)} of caches` : ""}. The trash keeps it whole until it's emptied, and restoring puts it back here.`,
      ),
    worktrees > 0 &&
      !deleting &&
      h.p(
        `Its ${plural(worktrees, "linked worktree")} ${worktrees === 1 ? "goes" : "go"} to the trash with it, and ${worktrees === 1 ? "comes" : "come"} back with it.`,
      ),
    brokenWorktrees > 0 &&
      h.p(`FleetFrog leaves ${plural(brokenWorktrees, "broken worktree")} in place.`),
    deleting &&
      brokenWorktrees > 0 &&
      h.p("Deleting this checkout also deletes its Git records for broken worktrees."),
    (deletionProblem === null || caches.length > 0) &&
      h.fieldset.class("min-w-0 space-y-3").children(
        h.legend.class("sr-only").children("Options"),
        caches.length > 0 &&
          h.label.class("flex items-start gap-2.5").children(
            h.input
              .attr("type", "checkbox")
              .checked(model.removeCaches || deleting)
              .disabled(deleting)
              .on("change", ({ checked }) => Message.CheckedCaches({ checked }))
              .class(checkbox),
            h.span(
              `Delete caches and dependencies now, freeing ${formatBytes(cacheBytes)}`,
              h.span.class("block text-xs text-ink-muted").children(
                caches
                  .slice(0, 5)
                  .map(({ path }) => path)
                  .join(", "),
                caches.length > 5 && ` and ${caches.length - 5} more`,
                ". Tools rebuild them when needed.",
              ),
            ),
          ),
        deletionProblem === null &&
          h.label.class("flex items-start gap-2.5").children(
            h.input
              .attr("type", "checkbox")
              .checked(deleting)
              .on("change", ({ checked }) => Message.CheckedPermanent({ checked }))
              .class(checkbox),
            h.span(
              "Skip the trash and delete it permanently",
              h.span
                .class("block text-xs text-ink-muted")
                .children(
                  safe
                    ? "It can be cloned again from its remote."
                    : "It can't be restored afterwards.",
                ),
            ),
          ),
        deleting &&
          !safe &&
          h.p
            .class(
              "flex items-start gap-2 rounded-md border border-danger/30 bg-danger-soft px-3 py-2 text-danger",
            )
            .children(
              Icon(h, TriangleAlert, "mt-0.5 size-6"),
              h.span(
                [
                  !nothingUnique(inspection) &&
                    `What only ${machine} has, listed above, is lost for good.`,
                  worktrees > 0 &&
                    `Its ${plural(worktrees, "linked worktree")} ${worktrees === 1 ? "is" : "are"} deleted too, without being checked for work of ${worktrees === 1 ? "its" : "their"} own.`,
                ]
                  .filter(Boolean)
                  .join(" "),
              ),
            ),
      ),
  ];
}

export const TrashCheckoutDialog = Html.component({
  name: "TrashCheckoutDialog",
  props: Schema.Struct({ label: Schema.String, machine: Machine, checkout: Checkout }),
  model: Model,
  message: Message,
  events: ActionEvents,
})
  .make({
    init: ($) =>
      $.set({ ...ready, result: null, removeCaches: true, permanently: false }).run(
        InspectCheckout.make({
          machineId: $.props.machine.id,
          path: $.props.checkout.path,
          worktree: null,
        }).pipe(Command.map((result) => Message.Inspected({ result }))),
      ),
    update: {
      Closed: ($) => $.emit(ActionEvents.Closed()),
      Inspected: ($, { result }) => $.evolve({ result }),
      CheckedCaches: ($, { checked }) => $.evolve({ removeCaches: checked }),
      CheckedPermanent: ($, { checked }) => $.evolve({ permanently: checked }),
      Submitted: ($) => {
        const { result, permanently, removeCaches, pending } = $.model;

        if (pending || result?._tag !== "Inspected") {
          return $.model;
        }

        const { fingerprint, deletionProblem } = result.inspection;

        if (permanently && deletionProblem !== null) {
          return $.model;
        }

        const path = $.props.checkout.path;

        return $.evolve({ pending: true, error: null }).run(
          startBatch({
            _tag: "Targeted",
            runs: [
              {
                machineId: $.props.machine.id,
                request: permanently
                  ? {
                      _tag: "Delete",
                      path,
                      fingerprint,
                      discardUniqueWork: !safeToDelete(result.inspection),
                    }
                  : {
                      _tag: "Trash",
                      path,
                      fingerprint,
                      removeCaches: removeCaches && result.inspection.caches.length > 0,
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
      const { label, checkout, machine } = h.props;
      const name = machineLabel(machine);
      const { result, permanently } = model;

      return InspectionForm(h, {
        ...model,
        title: permanently
          ? `Permanently delete ${label} on ${name}?`
          : `Move ${label} on ${name} to the trash?`,
        label: permanently ? "Delete permanently" : "Move to the trash",
        tone: permanently ? "danger" : "primary",
        onClose: Message.Closed(),
        onSubmit: Message.Submitted(),
        path: checkout.path,
        checking: `Checking what only ${name} has. It fetches from the remotes first, so this can take a moment.`,
        notice: result?._tag === "Inspected" ? result.inspection.deletionProblem : null,
        details: result?._tag === "Inspected" ? details(h, name, result.inspection, model) : null,
        failure:
          result === null || result._tag === "Inspected"
            ? null
            : "Couldn't check the checkout: " +
              (result._tag === "Failed"
                ? result.message
                : "The machine inspected the wrong thing."),
      });
    },
  })
  .pipe(Component.provide([InspectCheckout.layer, StartBatch.layer]));
