import { Effect, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { X } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { currentFleet, fleetQuery, patchFleet } from "#/rpc/fleetQuery.ts";
import { Hub, HubRequestError } from "#/rpc/Hub.ts";
import { Icon } from "#/ui/Icon.ts";
import { listEntry } from "#/ui/listEntry.ts";
import { finishSaving, SaveState, SaveStatus } from "#/ui/SaveState.ts";
import { SettingsSection } from "#/ui/SettingsSection.ts";
import { SidebarPage } from "#/ui/SidebarLayout.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";
import { CleanupChange, updateIgnoredBranches } from "@fleetfrog/protocol/domain/cleanup";

const whitespace = /\s/;

function additionProblem(name: string, branches: ReadonlyArray<string>) {
  if (name === "") {
    return "Enter a branch name to add.";
  }

  if (whitespace.test(name)) {
    return "Branch names can't contain spaces.";
  }

  return branches.includes(name) ? `${name} is already in the list.` : null;
}

const input = Html.ref("new-ignored-branch", "input");
const Branches = Schema.Array(Schema.String);

export const BranchMessage = UiSchema.TaggedEnum({
  ChangedDraft: { value: Schema.String },
  SubmittedBranch: {},
  RemovedBranch: { branch: Schema.String },
  FinishedSaving: { state: SaveState },
});

class SaveBranches extends Command.Service<SaveBranches>()("web/SaveBranches", {
  args: CleanupChange.fields,
  success: Schema.Void,
  error: HubRequestError,
  optimistic: (change) => [
    patchFleet((fleet) => ({
      ...fleet,
      cleanup: { ignoredBranches: updateIgnoredBranches(fleet.cleanup.ignoredBranches, change) },
    })),
  ],
}) {
  static readonly layer = this.toLayer(
    Effect.map(Hub, (hub) => (change) => hub.write((client) => client.UpdateCleanup({ change }))),
  );
}

const saveBranch = (change: CleanupChange) =>
  SaveBranches.make(change).pipe(finishSaving(BranchMessage.FinishedSaving));

export const IgnoredBranches = Html.component({
  name: "IgnoredBranches",
  props: Schema.Struct({ branches: Branches }),
  model: Schema.Struct({
    draft: Schema.String,
    problem: Schema.NullOr(Schema.String),
    state: SaveState,
  }),
  message: BranchMessage,
})
  .make({
    init: () => ({ draft: "", problem: null, state: SaveState.Idle() }),
    update: {
      ChangedDraft: ($, { value }) => $.evolve({ draft: value, problem: null }),
      SubmittedBranch: ($) => {
        if ($.model.state._tag === "Saving") {
          return $.model;
        }

        const name = $.model.draft.trim();
        const problem = additionProblem(name, $.props.branches);

        if (problem !== null) {
          return $.evolve({ problem }).run(HtmlCommand.focus(input, () => Component.noop));
        }

        return $.evolve({ draft: "", problem: null, state: SaveState.Saving() }).run(
          saveBranch({ branch: name, ignored: true }),
        );
      },
      RemovedBranch: ($, { branch }) => {
        if ($.model.state._tag === "Saving") {
          return $.model;
        }

        return $.evolve({ state: SaveState.Saving(), problem: null })
          .run(saveBranch({ branch, ignored: false }))
          .run(HtmlCommand.focus(input, () => Component.noop));
      },
      FinishedSaving: ($, { state }) => $.evolve({ state }),
    },
    view: (h, model) => {
      const { branches } = h.props;
      const saving = model.state._tag === "Saving";

      return SettingsSection(h, {
        title: "Ignored branches",
        status: SaveStatus(h, model),
        children: [
          h.div.class("space-y-3 px-5 py-4 max-xs:px-3").children(
            h.p
              .class("text-sm text-ink-muted")
              .children("Tidy branches skips branches with exactly these names, on every machine."),
            h.div.class("rounded-lg border border-line").children(
              branches.length === 0
                ? h.p.class("px-3 py-2.5 text-sm text-ink-muted").children("No branches ignored.")
                : h.ul.class("flex flex-wrap gap-1.5 px-3 py-2.5 max-xs:px-1").children(
                    branches.map((branch) =>
                      h.li
                        .key(branch)
                        .class(
                          "inline-flex max-w-full items-center gap-0.5 rounded-md border border-line bg-canvas ps-2",
                        )
                        .children(
                          h.span
                            .class("min-w-0 font-mono text-[0.8125rem] wrap-break-word")
                            .children(branch),
                          h.button
                            .attrs({
                              type: "button",
                              "aria-label": "Stop ignoring " + branch,
                              title: "Remove",
                            })
                            .disabled(saving)
                            .on("click", BranchMessage.RemovedBranch({ branch }))
                            .class(
                              "grid size-7 shrink-0 place-items-center rounded-md text-ink-muted max-xs:w-5 pointer-coarse:size-9 hover:bg-surface-raised hover:text-danger",
                            )
                            .children(Icon(h, X, "size-3.5")),
                        ),
                    ),
                  ),
              listEntry(h, {
                ...model,
                saving,
                id: "new-ignored-branch",
                input: h.input.ref(input),
                label: "Branch to ignore",
                placeholder: "release",
                onInput: (value) => BranchMessage.ChangedDraft({ value }),
                onSubmit: BranchMessage.SubmittedBranch(),
              }),
            ),
          ),
        ],
      });
    },
  })
  .pipe(Component.provide(SaveBranches.layer));

export const CleanupSettings = Html.component({
  name: "CleanupSettings",
  props: Schema.Struct({ route: AppRoute.subset(["CleanupSettings"]) }),
  model: Schema.Null,
  message: Schema.Never,
  queries: { fleet: fleetQuery },
}).make({
  init: () => null,
  update: () => null,
  view: (h) => {
    const fleet = currentFleet(h.queries.fleet);

    return SidebarPage(h, {
      title: "Cleanup",
      content: [
        fleet === null
          ? waitingForHub(h, h.queries.fleet, "settings", "Hub")
          : IgnoredBranches(h, {
              key: "branches",
              props: { branches: fleet.cleanup.ignoredBranches },
            }),
      ],
    });
  },
});
