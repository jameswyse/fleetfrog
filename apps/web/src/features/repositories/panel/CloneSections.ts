import { Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { HtmlCommand, Html } from "effect/ui/html";
import { CircleDashed, FolderDown, TriangleAlert } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { isAdmin } from "#/rpc/viewerRole.ts";
import { Button } from "#/ui/Button.ts";
import { Icon } from "#/ui/Icon.ts";
import { RunId, type ActionRun } from "@fleetfrog/protocol/domain/activity";
import { cloneSource, suggestCloneDestination } from "@fleetfrog/protocol/domain/cloneDestination";
import { machineLabel, Machine, Repository } from "@fleetfrog/protocol/domain/fleet";

import { checkoutPaths, cloneBlocker } from "../../actions/actionAvailability.ts";
import { describeOutcome } from "../../actions/actionCopy.ts";
import { submission, ready } from "../../actions/ActionForm.ts";
import {
  DestinationDraft,
  draftFromSuggestion,
  draftPath,
  draftProblem,
} from "../../actions/cloneDestinationDraft.ts";
import { CloneDestinationField, destinationRef } from "../../actions/CloneDestinationField.ts";
import { RunActivity } from "../../actions/RunActivity.ts";
import { activeCloneFor, latestCloneFor } from "../../actions/runLookup.ts";
import { showsResult } from "../../actions/shownResult.ts";
import { StartBatch, startBatch, batchResults } from "../../actions/StartBatch.ts";
import { rowFor, rowKeys } from "../renamedRepositories.ts";
import { RepositoryFleet } from "../repositoryFleet.ts";
import { focusPanel } from "./PanelHeader.ts";
import { panelQueries, runsOf } from "./panelQueries.ts";
import { PanelSection } from "./PanelSection.ts";

const names = new Intl.ListFormat("en", { type: "conjunction" });

function Whereabouts<M>(
  h: Html.H<M>,
  {
    fleet,
    repository,
    machine,
  }: {
    readonly fleet: RepositoryFleet;
    readonly repository: Repository;
    readonly machine: Machine;
  },
) {
  const label = machineLabel(machine);

  const holders = fleet.machines
    .filter(({ id }) => repository.checkouts.some(({ machineId }) => machineId === id))
    .map(machineLabel);

  let missing = `Not on ${label}.`;

  if (machine.lastDiscoveryAt === null) {
    missing = `${label} hasn't finished scanning its repository folders, so it may have ${repository.label} already.`;
  } else if (machine.connection._tag === "Offline") {
    missing = `Not on ${label} at its last scan.`;
  }

  return h.p
    .class("flex items-start gap-2.5 rounded-xl border border-line bg-surface px-3 py-2.5 text-sm")
    .children(
      Icon(h, CircleDashed, "mt-0.5 text-ink-muted"),
      h.span.children(
        missing,
        holders.length > 0 &&
          h.span.class("text-ink-muted").children(" It's on ", names.format(holders), "."),
      ),
    );
}

function Cloning<M>(h: Html.H<M>, { run }: { readonly run: ActionRun }) {
  return h.div
    .onMount(focusPanel({ target: "Cloning" }))
    .attr("tabindex", "-1")
    .class("space-y-2 text-sm outline-none")
    .children(
      RunActivity(h, { run, layout: "Stacked", align: "Start" }),
      run.state._tag === "Running" &&
        run.state.progress !== null &&
        h.p.class("font-mono text-xs break-words text-ink-muted").children(run.state.progress),
      h.a
        .attr("href", AppRoute.AuditLog.href({ search: { batch: run.batchId } }))
        .class("inline-block text-accent-text underline-offset-2 hover:underline")
        .children("View in the audit log"),
    );
}

const targetProps = { fleet: RepositoryFleet, repository: Repository, machine: Machine };

const Message = UiSchema.TaggedEnum({
  ...batchResults,
  ChangedDestination: { draft: DestinationDraft },
  AcceptedFolder: { draft: DestinationDraft },
  Submitted: {},
});

const inputId = "clone-destination";
const focusDestination = HtmlCommand.focus(destinationRef.at(inputId), () => Component.noop);

const CloneFormProps = Schema.Struct({
  ...targetProps,
  source: Schema.String,
  lastFailure: Schema.NullOr(Schema.Struct({ runId: RunId, reason: Schema.String })),
});

function suggestedDraft({ fleet, machine, repository }: typeof CloneFormProps.Type) {
  const suggestion = suggestCloneDestination({
    repository,
    target: machine,
    machines: fleet.machines,
    occupied: checkoutPaths(fleet.repositories, machine.id),
  });

  return draftFromSuggestion({ machine, suggestion, repositoryName: repository.name });
}

const problemWith = ({ fleet, machine }: typeof CloneFormProps.Type, draft: DestinationDraft) =>
  draftProblem({ draft, machine, repositories: fleet.repositories });

export const CloneForm = Html.component({
  name: "CloneForm",
  props: CloneFormProps,
  model: Schema.Struct({
    ...submission,
    draft: Schema.NullOr(DestinationDraft),
    refused: Schema.Boolean,
  }),
  message: Message,
})
  .make({
    init: () => ({ ...ready, refused: false, draft: null }),
    update: {
      ChangedDestination: ($, { draft }) => $.evolve({ draft }),
      AcceptedFolder: ($, { draft }) => $.evolve({ draft }).run(focusDestination),
      Submitted: ($) => {
        if ($.model.pending) {
          return $.model;
        }

        const { machine, repository } = $.props;
        const draft = $.model.draft ?? suggestedDraft($.props);

        if (problemWith($.props, draft) !== null) {
          return $.evolve({ refused: true }).run(focusDestination);
        }

        return $.evolve({ pending: true, error: null, refused: false }).run(
          startBatch({
            _tag: "Clone",
            repositoryKey: repository.key,
            targets: [{ machineId: machine.id, destination: draftPath(draft) }],
          }),
        );
      },
      Started: ($) => $.evolve(ready),
      FailedToConfirm: ($, { error }) => $.evolve({ pending: false, error }),
    },
    view: (h, { draft: edited, refused, pending, error }) => {
      const { machine, source, lastFailure } = h.props;
      const suggested = suggestedDraft(h.props);
      const draft = edited ?? suggested;
      const problem = refused ? problemWith(h.props, draft) : null;
      const label = machineLabel(machine);
      const root = machine.discoveryRoots.find(({ path }) => path === draft.root);
      const rootMissing = root?.status === "Missing" || root?.status === "NotFolder";
      let submitLabel = lastFailure === null ? `Clone to ${label}` : "Clone again";

      if (pending) {
        submitLabel = "Starting…";
      }

      return h.form
        .attr("novalidate", "")
        .on("submit", Message.Submitted())
        .class("max-w-3xl space-y-3 text-sm")
        .children(
          h.div.children(
            h.p.class("text-ink-muted").children("From"),
            h.p.class("mt-1 font-mono text-[0.8125rem] break-all").children(source),
          ),
          h.div.children(
            CloneDestinationField(h, {
              id: inputId,
              label: "Into",
              machine,
              value: draft,
              suggestedRoot: suggested.root,
              errorId: problem === null ? undefined : `${inputId}-help`,
              onChange: (next) => Message.ChangedDestination({ draft: next }),
              onAcceptFolder: (next) => Message.AcceptedFolder({ draft: next }),
            }),
            problem !== null &&
              h.p.attr("id", `${inputId}-help`).class("mt-1 text-danger").children(problem),
            problem === null &&
              rootMissing &&
              h.p
                .class("mt-1 text-changes")
                .children(
                  draft.root,
                  " doesn't exist on ",
                  label,
                  ". Choose another repository folder or fix it in Fleet.",
                ),
          ),
          h.div.class("flex flex-wrap items-center gap-3").children(
            Button(h, {
              tone: "primary",
              type: "submit",
              disabled: pending,
              className: "max-xs:px-1",
            }).children(
              Icon(h, FolderDown, "max-xs:hidden"),
              h.span.class("wrap-anywhere whitespace-normal").children(submitLabel),
            ),
            h.p.attr("role", "status").class("text-danger").children(error?.message),
          ),
          lastFailure !== null &&
            h.p
              .attrs(showsResult(lastFailure.runId))
              .class("flex items-start gap-2 rounded-lg bg-danger-soft px-2.5 py-2 text-danger")
              .children(
                Icon(h, TriangleAlert, "mt-0.5"),
                h.span
                  .class("min-w-0 break-words")
                  .children("The last clone didn't finish: ", lastFailure.reason),
              ),
        );
    },
  })
  .pipe(Component.provide(StartBatch.layer));

export const CloneSections = Html.component({
  name: "CloneSections",
  props: Schema.Struct(targetProps),
  model: Schema.Null,
  message: Schema.Never,
  queries: panelQueries,
}).make({
  init: () => null,
  update: () => null,
  view: (h) => {
    const { fleet, repository, machine } = h.props;
    const runs = runsOf(h.queries.runs);

    const target = {
      machineId: machine.id,
      repositoryKeys: rowKeys(rowFor(fleet, repository.key) ?? repository),
    };

    const cloning = activeCloneFor(runs, target);
    const last = latestCloneFor(runs, target);

    const lastOutcome =
      last?.state._tag === "Finished" && last.state.outcome._tag !== "Succeeded"
        ? { runId: last.id, ...describeOutcome(last.state.outcome) }
        : null;

    const source = cloneSource(repository);
    const blocker = cloneBlocker(machine);

    const clone = () => {
      if (cloning !== undefined) {
        return Cloning(h, { run: cloning });
      } else if (blocker !== null) {
        return h.div.class("space-y-2 text-sm").children(
          h.p
            .class("text-ink-muted")
            .children("It can't be cloned onto ", machineLabel(machine), " now: ", blocker, "."),
          machine.discoveryRoots.length === 0 &&
            isAdmin(h.queries.session) &&
            h.a
              .attr(
                "href",
                AppRoute.Machine.href({
                  params: { machineId: machine.id },
                  search: { tab: "settings" },
                }),
              )
              .class("inline-block text-accent-text underline-offset-2 hover:underline")
              .children("Set its repository folders"),
        );
      } else if (source !== undefined) {
        return CloneForm(h, {
          key: machine.id,
          props: {
            fleet,
            repository,
            machine,
            source,
            lastFailure:
              lastOutcome === null
                ? null
                : {
                    runId: lastOutcome.runId,
                    reason: lastOutcome.detail ?? lastOutcome.summary,
                  },
          },
        });
      }

      return h.p
        .class("text-sm text-ink-muted")
        .children("No machine has a remote for it, so there's nothing to clone it from.");
    };

    return h.div.class("space-y-3").children(
      Whereabouts(h, { fleet, repository, machine }),
      PanelSection(h, {
        title: "Clone",
        icon: Icon(h, FolderDown, "size-3.5"),
        tone: "neutral",
        children: [clone()],
      }),
    );
  },
});
