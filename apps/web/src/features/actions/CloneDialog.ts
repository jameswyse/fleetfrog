import { Record, Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { Button } from "#/ui/Button.ts";
import { suggestCloneDestination } from "@fleetfrog/protocol/domain/cloneDestination";
import { Fleet, Repository, machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { checkoutPaths, cloneBlocker } from "./actionAvailability.ts";
import { ActionEvents, ActionForm, formMessages, ready, submission } from "./ActionForm.ts";
import {
  DestinationDraft,
  draftFromSuggestion,
  draftPath,
  draftProblem,
  staleRootProblem,
} from "./cloneDestinationDraft.ts";
import { CloneDestinationField, destinationRef } from "./CloneDestinationField.ts";
import { StartBatch, startBatch } from "./StartBatch.ts";

const Props = Schema.Struct({ fleet: Fleet, repository: Schema.NullOr(Repository) });

const Message = UiSchema.TaggedEnum({
  ...formMessages,
  CheckedMachine: { id: MachineId, checked: Schema.Boolean },
  ChangedDestination: { id: MachineId, draft: DestinationDraft },
  AcceptedFolder: { id: MachineId, draft: DestinationDraft },
});

const Model = Schema.Struct({
  ...submission,
  error: Schema.Union([submission.error, Schema.String]),
  chosen: Schema.Array(MachineId),
  drafts: Schema.Record(Schema.String, DestinationDraft),
  problems: Schema.Record(Schema.String, Schema.String),
});

function destinations({ fleet, repository }: typeof Props.Type) {
  if (repository === null) {
    return [];
  }

  const holders = new Set(repository.checkouts.map(({ machineId }) => machineId));

  return fleet.machines
    .filter(({ id }) => !holders.has(id))
    .map((machine) => {
      const suggestion = suggestCloneDestination({
        repository,
        target: machine,
        machines: fleet.machines,
        occupied: checkoutPaths(fleet.repositories, machine.id),
      });

      const rootMissing =
        suggestion?.root.status === "Missing" || suggestion?.root.status === "NotFolder";

      return {
        machine,
        blocked: cloneBlocker(machine),
        draft: draftFromSuggestion({ machine, suggestion, repositoryName: repository.name }),
        warning:
          suggestion !== null && rootMissing
            ? `Its folder ${suggestion.root.path} doesn't exist. Choose another destination or fix the folder on the Machines page.`
            : null,
      };
    });
}

function selectedDestinations(
  candidates: ReturnType<typeof destinations>,
  chosen: ReadonlyArray<MachineId>,
) {
  return candidates.filter(
    ({ machine, blocked }) => blocked === null && chosen.includes(machine.id),
  );
}

export const CloneDialog = Html.component({
  name: "CloneDialog",
  props: Props,
  model: Model,
  message: Message,
  events: ActionEvents,
  restore: false,
})
  .make({
    init: () => ({
      ...ready,
      chosen: [],
      drafts: {},
      problems: {},
    }),
    update: {
      Closed: ($) => $.emit(ActionEvents.Closed()),
      CheckedMachine: ($, { id, checked }) =>
        $.evolve({
          chosen: (chosen) => (checked ? [...chosen, id] : chosen.filter((other) => other !== id)),
        }),
      ChangedDestination: ($, { id, draft }) =>
        $.evolve({ drafts: (drafts) => ({ ...drafts, [id]: draft }) }),
      AcceptedFolder: ($, { id, draft }) =>
        $.evolve({
          drafts: (drafts) => ({ ...drafts, [id]: draft }),
          problems: (problems) => Record.remove(problems, id),
        }).run(HtmlCommand.focus(destinationRef.at(`destination-${id}`), () => Component.noop)),
      Submitted: ($) => {
        if ($.model.pending || $.props.repository === null) {
          return $.model;
        }

        const { fleet, repository } = $.props;

        const targets = selectedDestinations(destinations($.props), $.model.chosen).map(
          ({ machine, draft }) => ({ machine, draft: $.model.drafts[machine.id] ?? draft }),
        );

        const problems = targets.flatMap(({ machine, draft }) => {
          const problem =
            draftProblem({ machine, draft, repositories: fleet.repositories }) ??
            staleRootProblem(machine, draft);

          return problem === null ? [] : [[machine.id, problem] as const];
        });

        const first = problems[0];

        if (first !== undefined) {
          return $.evolve({ problems: Object.fromEntries(problems), error: null }).run(
            HtmlCommand.focus(destinationRef.at(`destination-${first[0]}`), () => Component.noop),
          );
        }

        const [head, ...rest] = targets.map(({ machine, draft }) => ({
          machineId: machine.id,
          destination: draftPath(draft),
        }));

        if (head === undefined) {
          return $.evolve({ problems: {}, error: "Choose at least one machine to clone onto." });
        }

        return $.evolve({ pending: true, error: null, problems: {} }).run(
          startBatch({ _tag: "Clone", repositoryKey: repository.key, targets: [head, ...rest] }),
        );
      },
      Started: ($, { batchId }) => $.emit(ActionEvents.Started({ batchId })),
      FailedToConfirm: ($, { error }) => $.evolve({ pending: false, error }),
    },
    view: (h, model) => {
      const { repository } = h.props;

      if (repository === null) {
        return ActionForm(h, {
          ...model,
          title: "Clone repository",
          label: null,
          onClose: Message.Closed(),
          onSubmit: Message.Submitted(),
          body: [h.p("This repository is no longer in the fleet.")],
        });
      }

      const candidates = destinations(h.props);
      const count = selectedDestinations(candidates, model.chosen).length;

      return ActionForm(h, {
        ...model,
        title: `Clone ${repository.label}`,
        label: candidates.length === 0 ? null : count > 1 ? `Clone to ${count} machines` : "Clone",
        onClose: Message.Closed(),
        onSubmit: Message.Submitted(),
        submitOnEnter: true,
        body:
          candidates.length === 0
            ? [h.p(`Every paired machine already has ${repository.label}.`)]
            : [
                h.p(
                  "Clones the default branch into a new folder. The folder must be inside one of the machine's repository folders.",
                ),
                h.fieldset.class("min-w-0 space-y-3").children(
                  h.legend
                    .class("mb-2 font-medium")
                    .children(`Machines without ${repository.label}`),
                  candidates.map(({ machine, blocked, warning, draft }) => {
                    const { id } = machine;
                    const checked = model.chosen.includes(id);
                    const value = model.drafts[id] ?? draft;

                    const replaced =
                      machine.discoveryRoots.length === 1 && value.root !== draft.root;

                    const problem = model.problems[id];
                    const inputId = `destination-${id}`;

                    return h.div
                      .key(id)
                      .class("rounded-md border border-line px-3 py-2.5")
                      .children(
                        h.label.class("flex items-center gap-2").children(
                          h.input
                            .attr("type", "checkbox")
                            .checked(checked)
                            .disabled(blocked !== null)
                            .on("change", ({ checked: selected }) =>
                              Message.CheckedMachine({ id, checked: selected }),
                            )
                            .class("size-4 accent-accent"),
                          h.span.class("font-medium").children(machineLabel(machine)),
                          blocked !== null &&
                            h.span.class("text-ink-muted").children(`· ${blocked}`),
                        ),
                        blocked === null &&
                          warning !== null &&
                          h.p.class("mt-1 ms-6 text-changes").children(warning),
                        checked &&
                          h.div.class("mt-2 ms-6").children(
                            CloneDestinationField(h, {
                              id: inputId,
                              label: "Destination",
                              machine,
                              value,
                              errorId: problem === undefined ? undefined : `${inputId}-error`,
                              onChange: (next) => Message.ChangedDestination({ id, draft: next }),
                            }),
                            replaced &&
                              Button(h, {
                                size: "compact",
                                className: "mt-2 max-w-full",
                                onPress: Message.AcceptedFolder({
                                  id,
                                  draft: { ...value, root: draft.root },
                                }),
                              }).children(h.span.class("truncate").children(`Use ${draft.root}`)),
                            problem !== undefined &&
                              h.p
                                .attr("id", `${inputId}-error`)
                                .class("mt-1 text-danger")
                                .children(problem),
                          ),
                      );
                  }),
                ),
              ],
      });
    },
  })
  .pipe(Component.provide(StartBatch.layer));
