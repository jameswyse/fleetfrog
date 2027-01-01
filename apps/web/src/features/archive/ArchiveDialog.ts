import { Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Button } from "#/ui/Button.ts";
import { plural } from "#/ui/plural.ts";
import { SaveState, SaveStatus } from "#/ui/SaveState.ts";
import { Checkout } from "@fleetfrog/protocol/domain/checkout";
import { Machine, Repository, machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { SharedArchivePage } from "@fleetfrog/protocol/domain/sharedArchive";
import { CappedNames } from "@fleetfrog/protocol/domain/trash";

import {
  ActionForm,
  ActionEvents,
  formMessages,
  ready,
  submission,
} from "../actions/ActionForm.ts";
import { StartBatch, startBatch } from "../actions/StartBatch.ts";
import { BrokenClonesWarning } from "../cleanup/borrowingClones.ts";
import { ArchiveFolderField } from "../fleet/ArchiveFolderField.ts";
import { planArchive } from "./archiveAvailability.ts";
import { FindBorrowingClones } from "./FindBorrowingClones.ts";
import { ReviewSharedArchive, reviewFiles, usesSharedArchive } from "./SharedArchive.ts";

import type { ArchivePlan } from "@fleetfrog/protocol/domain/archivePlan";

const Message = UiSchema.TaggedEnum({
  ...formMessages,
  Picked: { shared: Schema.Boolean },
  Checked: { page: SharedArchivePage },
  FoundClones: { clones: Schema.NullOr(CappedNames) },
  ChangedSave: { state: SaveState },
});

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
        h.dd.class("font-mono text-[0.8125rem] break-all").children(checkout.path),
        h.dt.class("text-ink-muted").children("To"),
        h.dd.class("font-mono text-[0.8125rem] break-all").children(destination),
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
                .class("font-mono text-[0.8125rem] break-all")
                .children(from, " ", h.span.class("text-ink-muted").children("→"), " ", to),
            ),
          ),
      ),
  ];
}

function clonesWarning<M>(
  h: Html.H<M>,
  clones: typeof CappedNames.Type | null,
  action: "Archive" | "Trash",
) {
  return h.div
    .attr("role", "status")
    .children(clones && h.div.class("mb-4").children(BrokenClonesWarning(h, clones, action)));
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
  model: Schema.Struct({
    ...submission,
    shared: Schema.Boolean,
    page: Schema.NullOr(SharedArchivePage),
    clones: Schema.NullOr(CappedNames),
    save: SaveState,
  }),
  message: Message,
  events: ActionEvents,
})
  .make({
    init: ($) => {
      const { machine, checkout } = $.props;
      const shared = usesSharedArchive(machine);
      const initial = { ...ready, shared, page: null, clones: null, save: SaveState.Idle() };
      const target = { machineId: machine.id, path: checkout.path };

      const review = ReviewSharedArchive.make(target).pipe(
        Command.map((page) => Message.Checked({ page })),
      );

      const findClones = FindBorrowingClones.make(target).pipe(
        Command.match({
          onSuccess: (clones) => Message.FoundClones({ clones }),
          onFailure: () => Message.FoundClones({ clones: null }),
        }),
      );

      const findsClones =
        machine.connection._tag === "Online" &&
        machine.connection.capabilities.findsBorrowingClones === true;

      return $.set(initial).run(...(shared ? [review] : []), ...(findsClones ? [findClones] : []));
    },
    update: {
      Closed: ($) => $.emit(ActionEvents.Closed()),
      Picked: ($, { shared }) => $.evolve({ shared }),
      Checked: ($, { page }) => $.evolve({ page }),
      FoundClones: ($, { clones }) => $.evolve({ clones }),
      ChangedSave: ($, { state }) => $.evolve({ save: state }),
      Submitted: ($) => {
        const { machine, checkout } = $.props;

        if ($.model.shared) {
          const { page, pending } = $.model;

          if (pending || page?._tag !== "Available" || !page.review) {
            return $.model;
          }

          return $.evolve({ pending: true, error: null }).run(
            startBatch({
              _tag: "Targeted",
              runs: [
                {
                  machineId: machine.id,
                  request: {
                    _tag: "ShareArchive",
                    path: checkout.path,
                    fingerprint: page.review.fingerprint,
                  },
                },
              ],
            }),
          );
        }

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

      if (model.shared) {
        const { page } = model;
        const review = page?._tag === "Available" ? page.review : null;

        return ActionForm(h, {
          ...model,
          title: `Archive ${repository.label} from ${name}?`,
          label: "Save to shared archive",
          disabled: !review,
          onClose: Message.Closed(),
          onSubmit: Message.Submitted(),
          body: [
            h.p.class("font-mono text-xs break-all").children(checkout.path),
            h.p
              .attr("role", "status")
              .children(
                page === null ? "Checking files…" : page._tag === "Failed" ? page.message : null,
              ),
            review && reviewFiles(h, review, "archive"),
            h.div.children(
              clonesWarning(h, review && model.clones, "Trash"),
              review && h.p(`The original moves to Trash on ${name} once the copy is checked.`),
            ),
            Button(h, { tone: "secondary", onPress: Message.Picked({ shared: false }) }).children(
              "Use a local folder instead",
            ),
          ],
        });
      }

      return ActionForm(h, {
        ...model,
        title: `Archive ${repository.label} on ${name}?`,
        label: "Archive",
        disabled: plan._tag !== "Ready",
        onClose: Message.Closed(),
        onSubmit: Message.Submitted(),
        body: [
          usesSharedArchive(machine) &&
            Button(h, { tone: "quiet", onPress: Message.Picked({ shared: true }) }).children(
              "Use the shared archive",
            ),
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
                    ? "Choose an Archive folder, such as ~/Archive."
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
          h.div.children(
            clonesWarning(h, model.clones, "Archive"),
            h.p
              .class("text-ink-muted")
              .children(
                `Close this checkout in editors and terminals on ${name} first. You can move it back from Repos › Archived.`,
              ),
          ),
        ],
      });
    },
  })
  .pipe(
    Component.provide([StartBatch.layer, ReviewSharedArchive.layer, FindBorrowingClones.layer]),
  );
