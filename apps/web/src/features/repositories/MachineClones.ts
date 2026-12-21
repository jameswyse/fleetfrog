import { Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { Button } from "#/ui/Button.ts";
import { plural } from "#/ui/plural.ts";
import { RepositoryClone } from "@fleetfrog/protocol/domain/activity";
import { Fleet, Machine, Repository, machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";

import { cloneBlocker } from "../actions/actionAvailability.ts";
import { DestinationDraft, draftPath } from "../actions/cloneDestinationDraft.ts";
import { CloneDestinationField, destinationRef } from "../actions/CloneDestinationField.ts";
import {
  clonableDestinations,
  problemsFor,
  rowsFor,
  selectedDestinations,
} from "./groupCloneDestinations.ts";

const focusDestination = (key: RepositoryKey) =>
  HtmlCommand.focus(destinationRef.at(`destination-${key}`), () => Component.noop);

const Props = Schema.Struct({
  fleet: Fleet,
  pending: Schema.Boolean,
  machine: Machine,
  repositories: Schema.Array(Repository),
});

export const cloneEvents = {
  Closed: {},
  Submitted: { clones: Schema.NonEmptyArray(RepositoryClone) },
};

const Events = UiSchema.TaggedEnum(cloneEvents);

const Message = UiSchema.TaggedEnum({
  Closed: {},
  Submitted: {},
  CheckedRepository: { key: RepositoryKey, checked: Schema.Boolean },
  ChangedDestination: { key: RepositoryKey, draft: DestinationDraft },
  AcceptedFolder: { key: RepositoryKey, draft: DestinationDraft },
  ClickedChangeFolder: { key: RepositoryKey },
});

const Model = Schema.Struct({
  edits: Schema.Record(Schema.String, DestinationDraft),
  chosen: Schema.Array(RepositoryKey),
  editing: Schema.Array(RepositoryKey),
});

export const MachineClones = Html.component({
  name: "MachineClones",
  props: Props,
  model: Model,
  message: Message,
  events: Events,
  restore: false,
}).make({
  init: ({ props }) => {
    const candidates = clonableDestinations(
      rowsFor({
        fleet: props.fleet,
        repositories: props.repositories,
        machine: props.machine,
        edits: {},
      }),
    );

    const problems = problemsFor({
      fleet: props.fleet,
      machine: props.machine,
      chosen: candidates,
    });

    return {
      edits: {},
      chosen: candidates.flatMap(({ key }) => (problems.has(key) ? [] : [key])),
      editing: [],
    };
  },
  update: {
    Closed: ($) => $.emit(Events.Closed()),
    CheckedRepository: ($, { key, checked }) =>
      $.evolve({
        chosen: (chosen) =>
          checked
            ? chosen.includes(key)
              ? chosen
              : [...chosen, key]
            : chosen.filter((other) => other !== key),
      }),
    ChangedDestination: ($, { key, draft }) =>
      $.evolve({ edits: (edits) => ({ ...edits, [key]: draft }) }),
    AcceptedFolder: ($, { key, draft }) =>
      $.evolve({ edits: (edits) => ({ ...edits, [key]: draft }) }).run(focusDestination(key)),
    ClickedChangeFolder: ($, { key }) =>
      $.evolve({
        editing: (editing) => (editing.includes(key) ? editing : [...editing, key]),
      }).run(focusDestination(key)),
    Submitted: ($) => {
      if ($.props.pending || cloneBlocker($.props.machine) !== null) {
        return $.model;
      }

      const { fleet, machine, repositories } = $.props;

      const rows = rowsFor({
        fleet,
        repositories,
        machine,
        edits: $.model.edits,
      });

      const selected = selectedDestinations(rows, $.model.chosen);
      const problems = problemsFor({ fleet, machine, chosen: selected });
      const first = problems.keys().next().value;

      if (first !== undefined) {
        return $.run(
          HtmlCommand.focus(destinationRef.at(`destination-${first}`), () => Component.noop),
        );
      }

      const [head, ...rest] = selected.map(({ key, draft }) => ({
        repositoryKey: key,
        machineId: machine.id,
        destination: draftPath(draft),
      }));

      if (head === undefined) {
        return $.model;
      }

      return $.emit(Events.Submitted({ clones: [head, ...rest] }));
    },
  },
  view: (h, model) => {
    const { fleet, machine, repositories, pending } = h.props;

    const rows = rowsFor({ fleet, repositories, machine, edits: model.edits });
    const selected = selectedDestinations(rows, model.chosen);
    const problems = problemsFor({ fleet, machine, chosen: selected });

    const submitLabel =
      selected.length === 0
        ? "Clone"
        : `Clone ${plural(selected.length, "repository", "repositories")}`;

    return h.form
      .attr("novalidate", "")
      .on("submit", Message.Submitted())
      .class("space-y-4")
      .children(
        h.fieldset
          .disabled(pending)
          .class("min-w-0")
          .children(
            h.legend
              .class("mb-2 font-medium")
              .children(`Repositories to clone to ${machineLabel(machine)}`),
            h.ul
              .class("max-h-80 overflow-auto overscroll-contain rounded-md border border-line")
              .children(
                rows.map((row) => {
                  const { repository } = row;
                  const { key } = repository;
                  const checked = model.chosen.includes(key);
                  const problem = problems.get(key);
                  const inputId = `destination-${key}`;

                  const open =
                    checked &&
                    (model.editing.includes(key) ||
                      model.edits[key] !== undefined ||
                      problem !== undefined);

                  if (row._tag === "Unclonable") {
                    return h.li
                      .key(key)
                      .class(
                        "flex items-start gap-3 border-b border-line px-3 py-2 last:border-b-0",
                      )
                      .children(
                        h.input
                          .attr("type", "checkbox")
                          .disabled(true)
                          .attr("aria-label", repository.label)
                          .class("mt-0.5 size-4 shrink-0 accent-accent"),
                        h.span
                          .class("grid min-w-0")
                          .children(
                            h.span
                              .class("truncate font-medium text-ink-muted")
                              .children(repository.label),
                            h.span
                              .class("text-xs text-changes")
                              .children("No remote to clone from"),
                          ),
                      );
                  }

                  const { draft, suggested } = row;

                  const replaced =
                    machine.discoveryRoots.length === 1 && draft.root !== suggested.root;

                  return h.li
                    .key(key)
                    .class("border-b border-line px-3 py-2 last:border-b-0")
                    .children(
                      h.div.class("flex items-start gap-3").children(
                        h.input
                          .attr("id", `clone-${key}`)
                          .attr("type", "checkbox")
                          .checked(checked)
                          .on("change", ({ checked: next }) =>
                            Message.CheckedRepository({ key, checked: next }),
                          )
                          .class("mt-0.5 size-4 shrink-0 accent-accent"),
                        h.span
                          .class("grid min-w-0 flex-1")
                          .children(
                            h.label
                              .attr("for", `clone-${key}`)
                              .class("cursor-pointer truncate font-medium")
                              .children(repository.label),
                            !open &&
                              h.span
                                .class("truncate font-mono text-xs text-ink-muted")
                                .children(draftPath(draft)),
                          ),
                        checked &&
                          !open &&
                          h.button
                            .attr("type", "button")
                            .on("click", Message.ClickedChangeFolder({ key }))
                            .class(
                              "shrink-0 rounded px-1 text-xs font-medium text-accent-text hover:underline",
                            )
                            .children("Change folder"),
                      ),
                      open &&
                        h.div.class("mt-2 ms-7").children(
                          CloneDestinationField(h, {
                            id: inputId,
                            label: "Destination",
                            machine,
                            value: draft,
                            errorId: problem === undefined ? undefined : `${inputId}-error`,
                            onChange: (next) => Message.ChangedDestination({ key, draft: next }),
                          }),
                          replaced &&
                            Button(h, {
                              size: "compact",
                              className: "mt-2 max-w-full",
                              onPress: Message.AcceptedFolder({
                                key,
                                draft: { ...draft, root: suggested.root },
                              }),
                            }).children(h.span.class("truncate").children(`Use ${suggested.root}`)),
                          problem !== undefined &&
                            h.p
                              .attr("id", `${inputId}-error`)
                              .class("mt-1 text-danger")
                              .children(problem),
                        ),
                    );
                }),
              ),
          ),
        h.div.class("flex justify-end gap-3").children(
          Button(h, { onPress: Message.Closed() }).children("Cancel"),
          Button(h, {
            tone: "primary",
            type: "submit",
            disabled: pending || selected.length === 0 || cloneBlocker(machine) !== null,
          }).children(pending ? "Starting…" : submitLabel),
        ),
      );
  },
});
