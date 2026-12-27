import { Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { CurrentSession } from "#/rpc/SessionService.ts";
import { plural } from "#/ui/plural.ts";
import { Checkout } from "@fleetfrog/protocol/domain/checkout";
import { Machine } from "@fleetfrog/protocol/domain/fleet";
import { untrackedReplacements } from "@fleetfrog/protocol/domain/switchEligibility";

import {
  ActionEvents,
  ActionForm,
  formMessages,
  ready,
  submission,
} from "../actions/ActionForm.ts";
import {
  ChangesChoice,
  ChangesHandling,
  completeList,
  partialList,
  discardGuard,
  discardOption,
} from "../actions/ChangesChoice.ts";
import { StartBatch, startBatch } from "../actions/StartBatch.ts";
import { StashPopInstructions } from "../actions/StashPopInstructions.ts";

const Message = UiSchema.TaggedEnum({
  ...formMessages,
  ChangedHandling: { handling: ChangesHandling },
});

export const SwitchBranchDialog = Html.component({
  name: "SwitchBranchDialog",
  props: Schema.Struct({
    machine: Machine,
    checkout: Checkout,
    branch: Schema.String,
    changedFiles: Schema.Int,
  }),
  model: Schema.Struct({ ...submission, handling: ChangesHandling }),
  message: Message,
  events: ActionEvents,
  queries: { session: { query: CurrentSession, args: () => ({}) } },
})
  .make({
    init: () => ({ ...ready, handling: "Stash" }),
    update: {
      Closed: ($) => $.emit(ActionEvents.Closed()),
      ChangedHandling: ($, { handling }) => $.evolve({ handling }),
      Submitted: ($) => {
        const { machine, checkout, branch } = $.props;
        const discardChanges = $.model.handling === "Discard";

        if (
          $.model.pending ||
          $.props.changedFiles === 0 ||
          (discardChanges && !discardOption($.queries.session, machine).allowed)
        ) {
          return $.model;
        }

        return $.evolve({ pending: true, error: null }).run(
          startBatch({
            _tag: "Targeted",
            runs: [
              {
                machineId: machine.id,
                ...(discardChanges &&
                  checkout.status._tag === "Read" && {
                    guard: discardGuard(checkout, checkout.status.git),
                  }),
                request: {
                  _tag: "Switch",
                  path: checkout.path,
                  branch,
                  stashChanges: !discardChanges,
                  discardChanges,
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
      const { machine, checkout, branch, changedFiles } = h.props;

      if (changedFiles === 0) {
        return ActionForm(h, {
          ...model,
          title: `Switch to ${branch}?`,
          label: null,
          onClose: Message.Closed(),
          onSubmit: Message.Closed(),
          body: [h.p("There are no tracked changes left. Choose the branch again to switch.")],
        });
      }

      const git = checkout.status._tag === "Read" ? checkout.status.git : null;
      const head = git?.head ?? null;
      const replacements = git ? untrackedReplacements(git) : [];
      const discarding = model.handling === "Discard";

      const { offered, blocked, allowed } = discardOption(h.queries.session, machine);

      return ActionForm(h, {
        ...model,
        title: `Switch to ${branch}?`,
        label: discarding ? "Discard and switch" : "Stash and switch",
        tone: discarding ? "danger" : "primary",
        disabled: discarding && !allowed,
        onClose: Message.Closed(),
        onSubmit: Message.Submitted(),
        body: [
          h.p(`${plural(changedFiles, "tracked file has", "tracked files have")} changes.`),
          replacements.length > 0 &&
            h.div
              .class("space-y-2")
              .children(
                h.p(
                  "Git will also replace these untracked files and save their contents with your changes.",
                ),
                h.ul
                  .class("max-h-48 overflow-auto rounded-md border border-line px-3 py-2")
                  .children(
                    replacements.map((path) =>
                      h.li.class("font-mono text-[0.8125rem] break-all").children(path),
                    ),
                  ),
              ),
          ChangesChoice(h, {
            blocked,
            offered,
            value: model.handling,
            onChange: (handling) => Message.ChangedHandling({ handling }),
            stash: [
              "They go into a new stash. ",
              StashPopInstructions(h, {
                path: checkout.path,
                branch: head === null || head._tag === "Detached" ? null : head.name,
              }),
            ],
            discard:
              git && !completeList(git)
                ? `They go to the Trash. ${partialList}`
                : "They go to the Trash instead of the Stashes list.",
          }),
        ],
      });
    },
  })
  .pipe(Component.provide(StartBatch.layer));
