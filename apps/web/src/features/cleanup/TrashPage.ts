import { Array, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Archive, FolderGit2, GitBranch } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { LiveFleet, LiveRuns } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { formatBytes } from "#/ui/formatBytes.ts";
import { Icon } from "#/ui/Icon.ts";
import { MachineGlyph } from "#/ui/machineIcons/MachineIcon.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { SidebarPage } from "#/ui/SidebarLayout.ts";
import { TrashTarget } from "@fleetfrog/protocol/domain/action";
import { ActionRun } from "@fleetfrog/protocol/domain/activity";
import { DeletedBranch, DroppedStash } from "@fleetfrog/protocol/domain/checkout";
import { Machine, machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { TrashedCheckout } from "@fleetfrog/protocol/domain/trash";

import { machineBlocker } from "../actions/actionAvailability.ts";
import { describeActiveRunBriefly } from "../actions/actionCopy.ts";
import { ready, submission } from "../actions/ActionForm.ts";
import { StartBatch, batchResults, startBatch } from "../actions/StartBatch.ts";
import { PurgeDialog, PurgeSelection, purgeSelection } from "./PurgeDialog.ts";
import { sameTarget, trashEntries, type TrashEntry } from "./trashEntries.ts";

function activeRunOn(active: ReadonlyArray<ActionRun>, entry: TrashEntry) {
  return active.find(
    (run) =>
      run.machineId === entry.machine.id &&
      (run.request._tag === "Restore" || run.request._tag === "Purge") &&
      sameTarget(run.request.target, entry.target),
  );
}

function entryDetails<M>(h: Html.H<M>, entry: TrashEntry) {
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
    );

  if (item._tag === "Stash") {
    return [h.p.class("text-sm break-words").children(item.stash.message), where];
  }

  if (item._tag === "Branch") {
    return [
      h.p.class("font-mono text-[13px] break-all").children(item.branch.name),
      where,
      h.p
        .class("truncate text-xs text-ink-muted")
        .children(`${item.branch.sha.slice(0, 7)} ${item.branch.subject}`),
    ];
  }

  const { checkout } = item;

  return [
    h.p.class("text-sm font-medium").children(entry.repositoryLabel),
    where,
    h.p.class("font-mono text-xs break-all text-ink-muted").children(checkout.originalPath),
    checkout.lastCommit !== null &&
      h.p
        .class("truncate text-xs text-ink-muted")
        .children(
          checkout.branch !== null && h.span.class("font-mono").children(checkout.branch),
          " ",
          checkout.lastCommit.subject,
        ),
  ];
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
      repositoryLabel: Schema.String,
      target: TrashTarget,
      deletedAt: Schema.DateTimeUtc,
      item: Schema.TaggedUnion({
        Branch: { branch: DeletedBranch },
        Stash: { stash: DroppedStash },
        Checkout: { checkout: TrashedCheckout },
      }),
    }),
    run: Schema.UndefinedOr(ActionRun),
  }),
  model: Schema.Struct(submission),
  message: RowMessage,
  events: RowEvents,
  restore: false,
})
  .make({
    init: () => ready,
    update: {
      RequestedRestore: ($) => {
        const { machine, target } = $.props.entry;

        return $.model.pending
          ? $.model
          : $.evolve({ pending: true, error: null }).run(
              startBatch({
                _tag: "Targeted",
                runs: [{ machineId: machine.id, request: { _tag: "Restore", target } }],
              }),
            );
      },
      RequestedPurge: ($) =>
        $.emit(RowEvents.RequestedPurge({ selection: purgeSelection([$.props.entry]) })),
      Started: () => ready,
      FailedToConfirm: ($, { error }) => $.evolve({ pending: false, error }),
    },
    view: (h, { pending, error }) => {
      const { entry, run } = h.props;
      const blocked = machineBlocker(entry.machine, "Restore");
      const icon = { Branch: GitBranch, Stash: Archive, Checkout: FolderGit2 }[entry.item._tag];

      return h.li.class("flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3").children(
        Icon(h, icon, "text-ink-muted"),
        h.div
          .class("min-w-0 flex-1 max-md:basis-48")
          .children(
            entryDetails(h, entry),
            h.p
              .attr("role", "status")
              .class("text-xs text-danger empty:hidden")
              .children(error?.message),
          ),
        run !== undefined
          ? h.span.class("text-sm text-sync").children(`${describeActiveRunBriefly(run)}…`)
          : blocked !== null
            ? h.span.class("text-sm text-ink-muted").children(blocked)
            : h.div.class("flex gap-2").children(
                Button(h, {
                  disabled: pending,
                  onPress: RowMessage.RequestedRestore(),
                }).children("Restore"),
                Button(h, { tone: "quiet", onPress: RowMessage.RequestedPurge() }).children(
                  "Delete permanently",
                ),
              ),
      );
    },
  })
  .pipe(Component.provide(StartBatch.layer));

export const TrashPage = Html.component({
  name: "TrashPage",
  props: Schema.Struct({ route: AppRoute.subset(["Trash"]) }),
  model: Schema.NullOr(PurgeSelection),
  message: Message,
  restore: false,
  queries: {
    hub: { query: LiveFleet, args: () => ({}) },
    runs: { query: LiveRuns, args: () => ({}) },
  },
}).make({
  init: () => null,
  update: {
    RequestedPurge: (_, { selection }) => selection,
    ClosedPurge: () => null,
  },
  view: (h, purging) => {
    const { hub, runs } = h.queries;
    const fleet = AsyncResult.isSuccess(hub) ? hub.value.snapshot?.fleet : null;
    const active = AsyncResult.isSuccess(runs) ? runs.value.active : [];

    const rows = fleet
      ? trashEntries(fleet).map((entry) => ({ entry, run: activeRunOn(active, entry) }))
      : [];

    const purgeable = rows.flatMap(({ entry, run }) =>
      run === undefined && machineBlocker(entry.machine, "Purge") === null ? [entry] : [],
    );

    return SidebarPage(h, {
      title: "Trash",
      action: h.div.class("contents").children(
        Array.isArrayNonEmpty(purgeable) &&
          Button(h, {
            tone: "danger",
            onPress: Message.RequestedPurge({ selection: purgeSelection(purgeable) }),
          }).children("Empty the trash"),
      ),
      content: [
        h.p
          .class("max-w-prose text-sm text-ink-muted")
          .children(
            "Checkouts, branches and stashes FleetFrog deleted stay here until you empty the trash. Restoring one puts it back where it was.",
          ),
        !fleet &&
          h.p.class("py-16 text-center text-sm text-ink-muted").children("Waiting for the hub…"),
        fleet &&
          rows.length === 0 &&
          h.div
            .class("rounded-xl border border-dashed border-line px-6 py-10 text-center text-sm")
            .children(
              h.p.class("font-medium").children("The trash is empty"),
              h.p
                .class("mt-1 text-ink-muted")
                .children(
                  "Checkouts you move to the trash, and branches and stashes you delete, appear here.",
                ),
            ),
        rows.length > 0 &&
          h.ul.class("divide-y divide-line rounded-xl border border-line bg-surface").children(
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
