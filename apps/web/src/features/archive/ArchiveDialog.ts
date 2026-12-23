import { Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { plural } from "#/ui/plural.ts";
import { Checkout } from "@fleetfrog/protocol/domain/checkout";
import { Machine, Repository, machineLabel } from "@fleetfrog/protocol/domain/fleet";

import {
  ActionForm,
  ActionEvents,
  formMessages,
  ready,
  submission,
} from "../actions/ActionForm.ts";
import { StartBatch, startBatch } from "../actions/StartBatch.ts";
import { ArchiveFolderField } from "../fleet/ArchiveFolderField.ts";
import { SaveState, SaveStatus } from "../settings/SaveState.ts";
import { planArchive, type ArchivePlan } from "./archiveAvailability.ts";

const Message = UiSchema.TaggedEnum({ ...formMessages, ChangedSave: { state: SaveState } });

function archiveMoves<M>(
  h: Html.H<M>,
  checkout: Checkout,
  { destination, worktrees }: Extract<ArchivePlan, { _tag: "Ready" }>,
) {
  return [
    h.p("The whole folder moves, with its changes, stashes and ignored files:"),
    h.dl
      .class(
        "grid grid-cols-[4rem_minmax(0,1fr)] gap-x-3 gap-y-1 rounded-md border border-line bg-canvas px-3 py-2",
      )
      .children(
        h.dt.class("text-ink-muted").children("From"),
        h.dd.class("font-mono text-[13px] break-all").children(checkout.path),
        h.dt.class("text-ink-muted").children("To"),
        h.dd.class("font-mono text-[13px] break-all").children(destination),
      ),
    worktrees.length > 0 &&
      h.div(
        h.p(
          `Its ${plural(worktrees.length, "linked worktree")} ${worktrees.length === 1 ? "moves" : "move"} too, and Git repairs ${worktrees.length === 1 ? "its link" : "their links"}:`,
        ),
        h.ul
          .class("mt-2 space-y-1 rounded-md border border-line bg-canvas px-3 py-2")
          .children(
            worktrees.map(({ from, to }) =>
              h.li
                .key(from)
                .class("font-mono text-[13px] break-all")
                .children(from, " ", h.span.class("text-ink-muted").children("→"), " ", to),
            ),
          ),
      ),
    h.p
      .class("text-ink-muted")
      .children("If something is already at a destination, a number is added to it, such as -2."),
  ];
}

export const ArchiveDialog = Html.component({
  name: "ArchiveDialog",
  props: Schema.Struct({
    receivedAt: Schema.DateTimeUtc,
    repository: Repository,
    machine: Machine,
    checkout: Checkout,
    fromWorktree: Schema.NullOr(Schema.String),
  }),
  model: Schema.Struct({ ...submission, save: SaveState }),
  message: Message,
  events: ActionEvents,
})
  .make({
    init: () => ({ ...ready, save: SaveState.Idle() }),
    update: {
      Closed: ($) => $.emit(ActionEvents.Closed()),
      ChangedSave: ($, { state }) => $.evolve({ save: state }),
      Submitted: ($) => {
        const { machine, checkout } = $.props;

        if ($.model.pending || planArchive({ machine, checkout })._tag !== "Ready") {
          return $.model;
        }

        return $.evolve({ pending: true, error: null }).run(
          startBatch({
            _tag: "Targeted",
            runs: [{ machineId: machine.id, request: { _tag: "Archive", path: checkout.path } }],
          }),
        );
      },
      Started: ($, { batchId }) => $.emit(ActionEvents.Started({ batchId })),
      FailedToConfirm: ($, { error }) => $.evolve({ pending: false, error }),
    },
    view: (h, model) => {
      const { machine, checkout, repository, fromWorktree } = h.props;
      const name = machineLabel(machine);
      const plan = planArchive({ machine, checkout });
      const id = `archive-folder-${machine.id}`;

      return ActionForm(h, {
        ...model,
        title: `Archive ${repository.label} on ${name}?`,
        label: "Archive",
        disabled: plan._tag !== "Ready",
        onClose: Message.Closed(),
        onSubmit: Message.Submitted(),
        body: [
          fromWorktree !== null &&
            h.p(
              h.span.class("font-mono break-all").children(fromWorktree),
              " is a linked worktree. This archives its main checkout and moves the folders listed below.",
            ),
          plan._tag === "NeedsFolder" &&
            h.div.class("space-y-2").children(
              h.label
                .attr("for", id)
                .class("block font-medium")
                .children(`Archive folder on ${name}`),
              h.p
                .attr("id", id + "-description")
                .class("text-ink-muted")
                .children(
                  plan.problem === null
                    ? "This machine has no Archive folder yet. Choose where archived checkouts go, such as ~/Archive."
                    : `${plan.problem}. Choose another folder.`,
                ),
              ArchiveFolderField(h, {
                key: machine.id,
                props: { id, machine, receivedAt: h.props.receivedAt },
                onEmit: (state) => Message.ChangedSave({ state }),
              }),
              SaveStatus(h, { state: model.save }),
            ),
          plan._tag === "Blocked" && h.p.class("text-danger").children(plan.reason, "."),
          ...(plan._tag === "Ready" ? archiveMoves(h, checkout, plan) : []),
          h.p
            .class("text-ink-muted")
            .children(
              `It leaves the grid on the Repos page and joins the archive, which opens from the same page. You can move it back from there. Close it in any editor or terminal on ${name} first.`,
            ),
        ],
      });
    },
  })
  .pipe(Component.provide(StartBatch.layer));
