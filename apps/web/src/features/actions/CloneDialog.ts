import { Record, Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { MachineLabel } from "#/ui/machineIcons/MachineLabel.ts";
import { TextField } from "#/ui/TextField.ts";
import { suggestCloneDestination } from "@fleetfrog/protocol/domain/cloneDestination";
import { Repository } from "@fleetfrog/protocol/domain/fleet";
import { GithubClonePath, githubClone } from "@fleetfrog/protocol/domain/github";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { RepositoryFleet } from "../repositories/repositoryFleet.ts";
import { checkoutPaths, cloneBlocker } from "./actionAvailability.ts";
import { ActionEvents, ActionForm, formMessages, ready, submission } from "./ActionForm.ts";
import {
  DestinationDraft,
  draftFromSuggestion,
  draftPath,
  draftProblem,
} from "./cloneDestinationDraft.ts";
import { CloneDestinationField, destinationRef } from "./CloneDestinationField.ts";
import { StartBatch, startBatch } from "./StartBatch.ts";

const Props = Schema.Struct({
  fleet: RepositoryFleet,
  repository: Schema.Union([Schema.NullOr(Repository), Schema.Literal("github")]),
});

const Message = UiSchema.TaggedEnum({
  ...formMessages,
  ChangedSource: { value: Schema.String },
  CheckedMachine: { id: MachineId, checked: Schema.Boolean },
  ChangedDestination: { id: MachineId, draft: DestinationDraft },
  AcceptedFolder: { id: MachineId, draft: DestinationDraft },
});

const Model = Schema.Struct({
  ...submission,
  source: Schema.String,
  error: Schema.Union([submission.error, Schema.String]),
  chosen: Schema.Array(MachineId),
  drafts: Schema.Record(Schema.String, DestinationDraft),
  problems: Schema.Record(Schema.String, Schema.String),
});

function cloneSource({ fleet, repository }: typeof Props.Type, input: string) {
  if (repository !== "github") {
    return { repository, github: null };
  }

  const path = input
    .trim()
    .replace(/^https:\/\/github\.com\//iu, "")
    .replace(/\/$/u, "")
    .replace(/\.git$/iu, "");

  if (!Schema.is(GithubClonePath)(path)) {
    return { repository: null, github: null };
  }

  const github = githubClone(path);
  const existing = fleet.repositories.find(({ key }) => key === github.repository.key);

  return {
    github,
    repository: { ...github.repository, checkouts: existing?.checkouts ?? [] },
  };
}

function destinations(fleet: RepositoryFleet, repository: Repository) {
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
          suggestion?.root.status === "Unavailable"
            ? "Folder unavailable. Choose another destination."
            : suggestion !== null && rootMissing
              ? `${suggestion.root.path} doesn't exist. Choose another destination or fix the folder in Fleet.`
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
})
  .make({
    init: () => ({
      ...ready,
      source: "",
      chosen: [],
      drafts: {},
      problems: {},
    }),
    update: {
      Closed: ($) => $.emit(ActionEvents.Closed()),
      ChangedSource: ($, { value }) =>
        $.evolve({ source: value, chosen: [], drafts: {}, problems: {}, error: null }),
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
        const { fleet } = $.props;
        const { repository, github } = cloneSource($.props, $.model.source);

        if ($.model.pending || repository === null) {
          return $.model;
        }

        const targets = selectedDestinations(destinations(fleet, repository), $.model.chosen).map(
          ({ machine, draft }) => ({ machine, draft: $.model.drafts[machine.id] ?? draft }),
        );

        const problems = targets.flatMap(({ machine, draft }) => {
          const problem = draftProblem({ machine, draft, repositories: fleet.repositories });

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
          startBatch(
            github
              ? { _tag: "CloneGithub", path: github.path, targets: [head, ...rest] }
              : { _tag: "Clone", repositoryKey: repository.key, targets: [head, ...rest] },
          ),
        );
      },
      Started: ($, { batchId }) => $.emit(ActionEvents.Started({ batchId })),
      FailedToConfirm: ($, { error }) => $.evolve({ pending: false, error }),
    },
    view: (h, model) => {
      const { repository, github: remote } = cloneSource(h.props, model.source);
      const github = h.props.repository === "github";

      const source =
        github &&
        TextField(h, {
          name: "github-repository",
          label: "GitHub repository",
          element: h.input.attrs({
            autofocus: "",
            placeholder: "owner/repo",
            spellcheck: "false",
            autocapitalize: "none",
            autocomplete: "off",
          }),
          hint: remote?.url ?? "Enter owner/repo or paste a GitHub HTTPS URL.",
          value: model.source,
          disabled: model.pending,
          onUpdate: (value) => Message.ChangedSource({ value }),
        });

      if (repository === null) {
        return ActionForm(h, {
          ...model,
          title: github ? "Clone from GitHub" : "Clone repository",
          label: github ? "Clone" : null,
          disabled: true,
          onClose: Message.Closed(),
          onSubmit: Message.Submitted(),
          body: github ? [source] : [h.p("This repository is no longer in the fleet.")],
        });
      }

      const candidates = destinations(h.props.fleet, repository);
      const count = selectedDestinations(candidates, model.chosen).length;

      return ActionForm(h, {
        ...model,
        title: github ? "Clone from GitHub" : `Clone ${repository.label}`,
        label: candidates.length === 0 ? null : count > 1 ? `Clone to ${count} machines` : "Clone",
        onClose: Message.Closed(),
        onSubmit: Message.Submitted(),
        disabled: github && count === 0,
        submitOnEnter: !github,
        body:
          candidates.length === 0
            ? [source, h.p(`Every paired machine already has ${repository.label}.`)]
            : [
                source,
                h.fieldset.class("min-w-0 space-y-3").children(
                  h.legend
                    .class("mb-2 font-medium")
                    .children(github ? "Choose machines" : `Machines without ${repository.label}`),
                  candidates.map(({ machine, blocked, warning, draft }) => {
                    const { id } = machine;
                    const checked = model.chosen.includes(id);
                    const value = model.drafts[id] ?? draft;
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
                          h.span
                            .class("font-medium")
                            .children(MachineLabel(h, { key: machine.id, machine })),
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
                              suggestedRoot: draft.root,
                              errorId: problem === undefined ? undefined : `${inputId}-error`,
                              onChange: (next) => Message.ChangedDestination({ id, draft: next }),
                              onAcceptFolder: (next) => Message.AcceptedFolder({ id, draft: next }),
                            }),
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
