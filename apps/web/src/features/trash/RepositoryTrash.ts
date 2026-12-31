import { Array, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { Archive, FolderGit2, GitBranch } from "lucide";

import { LiveRuns } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { dateOnly } from "#/ui/dateFormats.ts";
import { formatBytes } from "#/ui/formatBytes.ts";
import { Icon } from "#/ui/Icon.ts";
import { MachineGlyph } from "#/ui/machineIcons/MachineIcon.ts";
import { recoveryActions, recoveryDetails, recoveryRow } from "#/ui/recoveryRow.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { TrashTarget } from "@fleetfrog/protocol/domain/action";
import { ActionRun, type RunsSnapshot } from "@fleetfrog/protocol/domain/activity";
import { trashKeptUntil } from "@fleetfrog/protocol/domain/automation";
import { DeletedBranch, DroppedStash } from "@fleetfrog/protocol/domain/checkout";
import { Fleet, Machine, machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import { RecordedTrashedCheckout } from "@fleetfrog/protocol/domain/trash";
import { sameTarget, trashEntries, type TrashEntry } from "@fleetfrog/protocol/domain/trashEntries";

import { machineBlocker } from "../actions/actionAvailability.ts";
import { describeActiveRunBriefly } from "../actions/actionCopy.ts";
import { actionStart, batchResults, StartBatch, startBatch } from "../actions/StartBatch.ts";
import { PurgeDialog, PurgeSelection, purgeSelection } from "./PurgeDialog.ts";
import { emptyTrash, trashList, trashSection } from "./trashSection.ts";

function activeRunOn(active: ReadonlyArray<ActionRun>, entry: TrashEntry) {
  return active.find(
    (run) =>
      run.machineId === entry.machine.id &&
      (run.request._tag === "Restore" || run.request._tag === "Purge") &&
      sameTarget(run.request.target, entry.target),
  );
}

function failedDeletion(latest: ReadonlyArray<ActionRun>, entry: TrashEntry) {
  const failed = latest.find(
    (run) =>
      run.machineId === entry.machine.id &&
      run.request._tag === "Purge" &&
      sameTarget(run.request.target, entry.target),
  );

  return failed?.state._tag === "Finished" && failed.state.outcome._tag === "Failed"
    ? failed.state.outcome.message
    : null;
}

function entryDetails<M>(
  h: Html.H<M>,
  {
    entry,
    keptUntil,
    problem,
  }: { entry: TrashEntry; keptUntil: number | null; problem: string | null },
) {
  const { item } = entry;

  const where = h.p
    .class("flex flex-wrap items-center gap-x-1.5 text-xs text-ink-muted")
    .children(
      h.span.children(
        item._tag === "Checkout" ? "Checkout on" : `${item._tag} in ${entry.repositoryLabel} on`,
      ),
      MachineGlyph(h, { key: entry.key, machine: entry.machine }),
      h.span.children(machineLabel(entry.machine)),
      h.span.attr("aria-hidden", "true").children("·"),
      h.span.children(
        "deleted ",
        RelativeTime(h, { key: entry.key, props: { at: entry.deletedAt } }),
      ),
      item._tag === "Checkout" && h.span.attr("aria-hidden", "true").children("·"),
      item._tag === "Checkout" && h.span.children(formatBytes(item.checkout.sizeBytes)),
      keptUntil !== null && h.span.attr("aria-hidden", "true").children("·"),
      keptUntil !== null && h.span.children(`kept until ${dateOnly.format(keptUntil)}`),
    );

  if (item._tag === "Stash") {
    return [h.p.class("text-sm font-medium break-words").children(item.stash.message), where];
  }

  if (item._tag === "Branch") {
    return [
      h.div.children(
        h.p.class("font-mono text-[0.8125rem] font-medium break-all").children(item.branch.name),
        h.p
          .class("truncate text-xs text-ink-muted")
          .children(`${item.branch.sha.slice(0, 7)} ${item.branch.subject}`),
      ),
      where,
    ];
  }

  const { checkout } = item;

  return [
    h.div.children(
      h.p.class("text-sm font-medium").children(entry.repositoryLabel),
      h.p.class("font-mono text-xs break-all text-ink-muted").children(checkout.originalPath),
      checkout.lastCommit !== null &&
        h.p
          .class("truncate text-xs text-ink-muted")
          .children(
            checkout.branch !== null && h.span.class("font-mono").children(checkout.branch),
            " ",
            checkout.lastCommit.subject,
          ),
    ),
    h.div.children(
      where,
      problem !== null &&
        h.p.class("text-xs text-danger").children(`Couldn't delete it. ${problem}`),
    ),
  ];
}

const noRuns: Pick<RunsSnapshot, "active" | "latest"> = { active: [], latest: [] };

function whenEmptied({ machine, item }: TrashEntry, automation: Fleet["automation"]) {
  const refuses = machine.connection._tag === "Online" && machineBlocker(machine, "Purge") !== null;

  return item._tag !== "Checkout" || refuses
    ? null
    : (trashKeptUntil(item.checkout, machine, automation)?.epochMilliseconds ?? null);
}

const Message = UiSchema.TaggedEnum({
  RequestedPurge: { selection: PurgeSelection },
  ClosedPurge: {},
});

const RowMessage = UiSchema.TaggedEnum({
  ...batchResults,
  RequestedRestore: {},
  RequestedPurge: {},
});

const RowEvents = UiSchema.TaggedEnum({ RequestedPurge: { selection: PurgeSelection } });

const TrashRow = Html.component({
  name: "TrashRow",
  props: Schema.Struct({
    entry: Schema.Struct({
      key: Schema.String,
      machine: Machine,
      repositoryKey: RepositoryKey,
      repositoryLabel: Schema.String,
      target: TrashTarget,
      deletedAt: Schema.DateTimeUtc,
      item: Schema.TaggedUnion({
        Branch: { branch: DeletedBranch },
        Stash: { stash: DroppedStash },
        Checkout: { checkout: RecordedTrashedCheckout },
      }),
    }),
    run: Schema.UndefinedOr(ActionRun),
    keptUntil: Schema.NullOr(Schema.Finite),
    problem: Schema.NullOr(Schema.String),
  }),
  model: Schema.Struct({ pending: Schema.Boolean }),
  message: RowMessage,
  reads: { toasts: { provider: ToastProvider, optional: true } },
  events: RowEvents,
})
  .make({
    init: () => ({ pending: false }),
    update: {
      RequestedRestore: ($) => {
        const { machine, target } = $.props.entry;

        return $.model.pending
          ? $.model
          : $.evolve({ pending: true })
              .send(ToastProvider, actionStart.cleared)
              .run(
                startBatch({
                  _tag: "Targeted",
                  runs: [{ machineId: machine.id, request: { _tag: "Restore", target } }],
                }),
              );
      },
      RequestedPurge: ($) =>
        $.emit(RowEvents.RequestedPurge({ selection: purgeSelection([$.props.entry]) })),
      Started: () => ({ pending: false }),
      FailedToConfirm: ($, { error }) =>
        $.evolve({ pending: false }).send(ToastProvider, actionStart.failed(error.message)),
    },
    view: (h, { pending }) => {
      const { entry, run, keptUntil, problem } = h.props;
      const blocked = machineBlocker(entry.machine, "Restore");
      const purgeBlocked = machineBlocker(entry.machine, "Purge");
      const icon = { Branch: GitBranch, Stash: Archive, Checkout: FolderGit2 }[entry.item._tag];

      return h.li.class(recoveryRow).children(
        Icon(h, icon, "text-ink-muted"),
        h.div.class(recoveryDetails).children(entryDetails(h, { entry, keptUntil, problem })),
        h.div.class(recoveryActions).children(
          run !== undefined
            ? h.span.class("text-sm text-sync").children(`${describeActiveRunBriefly(run)}…`)
            : [
                blocked === null
                  ? Button(h, {
                      disabled: pending,
                      onPress: RowMessage.RequestedRestore(),
                    }).children("Restore")
                  : h.span.class("text-sm text-ink-muted").children(blocked),
                purgeBlocked === null &&
                  Button(h, { tone: "quiet", onPress: RowMessage.RequestedPurge() }).children(
                    "Delete permanently",
                  ),
              ],
        ),
      );
    },
  })
  .pipe(Component.provide(StartBatch.layer));

export const RepositoryTrash = Html.component({
  name: "RepositoryTrash",
  props: Schema.Struct({ fleet: Fleet }),
  model: Schema.NullOr(PurgeSelection),
  message: Message,
  queries: { runs: { query: LiveRuns, args: () => ({}) } },
}).make({
  init: () => null,
  update: {
    RequestedPurge: (_, { selection }) => selection,
    ClosedPurge: () => null,
  },
  view: (h, purging) => {
    const { runs } = h.queries;
    const { active, latest } = AsyncResult.isSuccess(runs) ? runs.value : noRuns;
    const { automation } = h.props.fleet;

    const rows = trashEntries(h.props.fleet).map((entry) => {
      const problem = failedDeletion(latest, entry);

      return {
        entry,
        run: activeRunOn(active, entry),
        problem,
        keptUntil: problem === null ? whenEmptied(entry, automation) : null,
      };
    });

    const purgeable = rows.flatMap(({ entry, run }) =>
      run === undefined && machineBlocker(entry.machine, "Purge") === null ? [entry] : [],
    );

    return trashSection(h, {
      id: "repos",
      title: "Repos",
      action:
        Array.isArrayNonEmpty(purgeable) &&
        Button(h, {
          tone: "danger",
          size: "compact",
          onPress: Message.RequestedPurge({ selection: purgeSelection(purgeable) }),
        }).children("Empty the repos trash"),
      content: [
        rows.length === 0
          ? emptyTrash(h, "No deleted checkouts, branches or stashes.")
          : h.ul
              .key("entries")
              .attr("aria-label", "Deleted checkouts, branches and stashes")
              .class(trashList)
              .children(
                rows.map((row) =>
                  TrashRow(h, {
                    key: row.entry.key,
                    props: row,
                    onEmit: {
                      RequestedPurge: ({ selection }) => Message.RequestedPurge({ selection }),
                    },
                  }),
                ),
              ),
        purging !== null &&
          PurgeDialog(h, {
            key: "purge",
            props: purging,
            onEmit: { Closed: () => Message.ClosedPurge(), Started: () => Message.ClosedPurge() },
          }),
      ],
    });
  },
});
