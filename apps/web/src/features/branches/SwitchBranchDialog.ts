import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { CurrentSession } from "#/rpc/SessionService.ts";
import { plural } from "#/ui/plural.ts";
import { actionTiers } from "@fleetfrog/protocol/domain/action";
import { Checkout } from "@fleetfrog/protocol/domain/checkout";
import { Machine } from "@fleetfrog/protocol/domain/fleet";
import { mayRun } from "@fleetfrog/protocol/domain/user";

import { machineBlocker } from "../actions/actionAvailability.ts";
import {
  ActionEvents,
  ActionForm,
  formMessages,
  ready,
  submission,
} from "../actions/ActionForm.ts";
import { ChangesChoice, ChangesHandling } from "../actions/ChangesChoice.ts";
import { StartBatch, startBatch } from "../actions/StartBatch.ts";
import { StashPopInstructions } from "../actions/StashPopInstructions.ts";

import type { SessionState } from "#/rpc/SessionService.ts";

const Message = UiSchema.TaggedEnum({
  ...formMessages,
  ChangedHandling: { handling: ChangesHandling },
});

function discardOption(
  result: AsyncResult.AsyncResult<SessionState>,
  machine: Machine,
  unavailable: string | null,
) {
  const offered =
    AsyncResult.isSuccess(result) &&
    (result.value._tag === "Open" ||
      (result.value._tag === "SignedIn" && mayRun(result.value.user.role, actionTiers.Discard)));

  const blocked = machineBlocker(machine, "Discard") ?? unavailable;

  return { offered, blocked, allowed: offered && blocked === null };
}

export const SwitchBranchDialog = Html.component({
  name: "SwitchBranchDialog",
  props: Schema.Struct({
    machine: Machine,
    checkout: Checkout,
    branch: Schema.String,
    changedFiles: Schema.Int,
    discardUnavailable: Schema.NullOr(Schema.String),
  }),
  model: Schema.Struct({ ...submission, handling: ChangesHandling }),
  message: Message,
  events: ActionEvents,
  queries: { session: { query: CurrentSession, args: () => ({}) } },
  restore: false,
})
  .make({
    init: () => ({ ...ready, handling: "Stash" }),
    update: {
      Closed: ($) => $.emit(ActionEvents.Closed()),
      ChangedHandling: ($, { handling }) => $.evolve({ handling }),
      Submitted: ($) => {
        const { machine, checkout, branch, discardUnavailable } = $.props;
        const discardChanges = $.model.handling === "Discard";

        if (
          $.model.pending ||
          (discardChanges && !discardOption($.queries.session, machine, discardUnavailable).allowed)
        ) {
          return $.model;
        }

        return $.evolve({ pending: true, error: null }).run(
          startBatch({
            _tag: "Targeted",
            runs: [
              {
                machineId: machine.id,
                request: {
                  _tag: "Switch",
                  path: checkout.path,
                  branch,
                  stashChanges: true,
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
      const { machine, checkout, branch, changedFiles, discardUnavailable } = h.props;
      const head = checkout.status._tag === "Read" ? checkout.status.git.head : null;
      const discarding = model.handling === "Discard";

      const { offered, blocked, allowed } = discardOption(
        h.queries.session,
        machine,
        discardUnavailable,
      );

      return ActionForm(h, {
        ...model,
        title: `Switch to ${branch}?`,
        label: discarding ? "Discard and switch" : "Stash and switch",
        tone: discarding ? "danger" : "primary",
        disabled: discarding && !allowed,
        onClose: Message.Closed(),
        onSubmit: Message.Submitted(),
        body: [
          h.p(
            `${plural(changedFiles, "file has", "files have")} changes, which are cleared first so none are carried to `,
            h.span.class("font-mono break-all").children(branch),
            ". Untracked files stay where they are.",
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
            discard: "They go to the Trash instead of the Stashes list.",
          }),
        ],
      });
    },
  })
  .pipe(Component.provide(StartBatch.layer));
