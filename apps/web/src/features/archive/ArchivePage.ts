import { Array, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { Archive, ArchiveRestore, EyeOff, Trash2 } from "lucide";

import { AppRoute, ArchiveKind } from "#/app/routes.ts";
import { currentFleet, repositoryQuery } from "#/rpc/fleetQuery.ts";
import { LiveRuns } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { changedMenu, ContextMenuChange, OpenContextMenu } from "#/ui/ContextMenu.ts";
import { formatBytes } from "#/ui/formatBytes.ts";
import { Icon } from "#/ui/Icon.ts";
import { plural } from "#/ui/plural.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";
import { maximumBatchRuns, type ActionRun } from "@fleetfrog/protocol/domain/activity";
import { archiveCopies } from "@fleetfrog/protocol/domain/archiveCopies";
import { linkedWorktrees } from "@fleetfrog/protocol/domain/archivePlan";
import { Checkout } from "@fleetfrog/protocol/domain/checkout";
import { Machine, machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { SharedArchiveEntry } from "@fleetfrog/protocol/domain/sharedArchive";

import { machineBlocker } from "../actions/actionAvailability.ts";
import { describeActiveRunBriefly } from "../actions/actionCopy.ts";
import { actionStart, batchResults, StartBatch, startBatch } from "../actions/StartBatch.ts";
import { TrashCheckoutDialog } from "../cleanup/TrashCheckoutDialog.ts";
import { shelfList, type ShelfRow } from "../repositories/shelf/shelfList.ts";
import {
  kindFilter,
  machineFilter,
  matchesSearch,
  shelfPage,
} from "../repositories/shelf/shelfPage.ts";
import { CheckoutReading, ForgetCheckoutDialog } from "../repositories/UnavailableCheckout.ts";
import { archivedCheckouts, planUnarchive } from "./archiveAvailability.ts";
import { DeleteArchivesDialog } from "./DeleteArchivesDialog.ts";
import { folderName, RestoreArchiveDialog } from "./RestoreArchiveDialog.ts";
import { savedAt } from "./savedCopy.ts";
import { deletesSharedCopies, ReadSharedCopies, usesSharedArchive } from "./SharedArchive.ts";

const ArchiveDialogs = UiSchema.TaggedEnum({
  Trash: { machine: Machine, label: Schema.String, checkout: Checkout },
  Forget: { reading: CheckoutReading },
  RestoreShared: { entry: SharedArchiveEntry },
  DeleteShared: { entries: Schema.NonEmptyArray(SharedArchiveEntry) },
});

const Message = UiSchema.TaggedEnum({
  ...batchResults,
  Searched: { query: Schema.String },
  ChoseMachine: { machine: Schema.NullOr(MachineId) },
  ChoseKind: { kind: Schema.NullOr(ArchiveKind) },
  ClearedFilters: {},
  ShowedAll: {},
  RetriedShared: {},
  ChangedMenu: { change: ContextMenuChange },
  RequestedUnarchive: { machineId: MachineId, path: Schema.String },
  OpenedDialog: { dialog: ArchiveDialogs },
  ClosedDialog: {},
  StartedDialog: {},
  ToggledCopy: { id: Schema.String },
  ClearedSelection: {},
});
type Message = typeof Message.Type;
type View = Html.H<Message>;
type SharedEntry = typeof SharedArchiveEntry.Type;

const kindNames = { local: "Local", shared: "Shared archive" };

const retryShared = Command.make("web/RetrySharedCopies", {}, () => ReadSharedCopies.invalidate());

function localRow(
  h: View,
  { repository, machine, checkout }: ReturnType<typeof archivedCheckouts>[number],
  { run, starting }: { readonly run: ActionRun | undefined; readonly starting: boolean },
): ShelfRow<Message> {
  const key = `${machine.id}:${checkout.path}`;
  const { placement } = checkout;
  const plan = planUnarchive({ machine, checkout });
  const git = checkout.status._tag === "Read" ? checkout.status.git : null;
  const worktrees = linkedWorktrees(checkout);

  const status = (): ShelfRow<Message>["status"] => {
    if (run) {
      return { tone: "active", text: `${describeActiveRunBriefly(run)}…` };
    }

    if (checkout.unavailable) {
      return {
        tone: "blocked",
        text: [
          "Unavailable · Last read ",
          RelativeTime(h, { key: `read-${key}`, props: { at: checkout.scannedAt } }),
          ". Reconnect the drive or check that the agent can still read this folder.",
        ],
      };
    }

    return plan._tag === "Blocked" ? { tone: "blocked", text: plan.reason } : null;
  };

  const menu = (): ShelfRow<Message>["menu"] => {
    if (run) {
      return [];
    }

    if (checkout.unavailable) {
      return [
        [
          {
            kind: "action",
            label: "Forget checkout…",
            icon: Icon(h, EyeOff),
            opensDialog: true,
            onPick: Message.OpenedDialog({
              dialog: {
                _tag: "Forget",
                reading: {
                  machineId: machine.id,
                  path: checkout.path,
                  scannedAt: checkout.scannedAt,
                },
              },
            }),
          },
        ],
      ];
    }

    return [
      [
        {
          kind: "action",
          label: "Unarchive",
          icon: Icon(h, ArchiveRestore),
          disabled: plan._tag === "Blocked" || starting,
          onPick: Message.RequestedUnarchive({ machineId: machine.id, path: checkout.path }),
        },
      ],
      [
        {
          kind: "action",
          label: "Move to the trash…",
          icon: Icon(h, Trash2),
          destructive: true,
          opensDialog: true,
          disabled: machineBlocker(machine, "Trash") !== null,
          onPick: Message.OpenedDialog({
            dialog: { _tag: "Trash", machine, label: repository.label, checkout },
          }),
        },
      ],
    ];
  };

  return {
    key,
    icon: Archive,
    name: repository.label,
    origin: plan._tag === "Ready" ? plan.destination : checkout.path,
    originIsPath: true,
    machine,
    machineName: machineLabel(machine),
    details: [
      ...(git?.head._tag === "Branch" ? [git.head.name] : []),
      ...(worktrees.length > 0 ? [plural(worktrees.length, "linked worktree")] : []),
    ],
    note: git?.lastCommit
      ? [
          "Last commit ",
          RelativeTime(h, { key: `commit-${key}`, props: { at: git.lastCommit.committedAt } }),
        ]
      : null,
    status: status(),
    at: placement._tag === "Archive" ? placement.archivedAt : null,
    menu: menu(),
  };
}

function sharedRow(
  h: View,
  entry: SharedEntry,
  options: {
    readonly machine: Machine | undefined;
    readonly deletingNow: boolean;
    readonly deletable: boolean;
    readonly selected: ReadonlyArray<string>;
  },
): ShelfRow<Message> {
  const { machine, deletingNow, deletable, selected } = options;
  const { record, sourceName } = entry;
  const name = folderName(record.originalPath);

  const status = (): ShelfRow<Message>["status"] => {
    if (deletingNow) {
      return { tone: "active", text: "Deleting…" };
    }

    if (entry.deleting) {
      return { tone: "failed", text: "Only partly deleted. Delete it again to finish." };
    }

    return deletable ? null : { tone: "blocked", text: "Update the agent to delete saved copies." };
  };

  return {
    key: record.id,
    icon: Archive,
    name,
    origin: record.originalPath,
    originIsPath: true,
    machine,
    machineName: machine ? machineLabel(machine) : sourceName,
    details: ["Shared archive", formatBytes(record.storedBytes)],
    note: null,
    status: status(),
    at: record.archivedAt,
    ...(deletable &&
      !deletingNow && {
        choice: {
          label: `Select ${name} from ${sourceName}, saved ${savedAt(record)}`,
          checked: selected.includes(record.id),
          disabled: selected.length >= maximumBatchRuns && !selected.includes(record.id),
          onToggle: Message.ToggledCopy({ id: record.id }),
        },
      }),
    menu: deletingNow
      ? []
      : [
          entry.deleting
            ? []
            : [
                {
                  kind: "action",
                  label: "Restore…",
                  icon: Icon(h, ArchiveRestore),
                  opensDialog: true,
                  onPick: Message.OpenedDialog({ dialog: { _tag: "RestoreShared", entry } }),
                },
              ],
          [
            {
              kind: "action",
              label: "Delete permanently",
              icon: Icon(h, Trash2),
              destructive: true,
              opensDialog: true,
              disabled: !deletable,
              onPick: Message.OpenedDialog({
                dialog: { _tag: "DeleteShared", entries: [entry] },
              }),
            },
          ],
        ],
  };
}

const deletingIds = (active: ReadonlyArray<ActionRun>) =>
  active.flatMap(({ request }) => (request._tag === "DeleteArchive" ? [request.record.id] : []));

export const ArchivePage = Html.component({
  name: "ArchivePage",
  props: Schema.Struct({ route: AppRoute.subset(["Archive"]) }),
  model: Schema.Struct({
    menu: Schema.NullOr(OpenContextMenu),
    dialog: Schema.NullOr(ArchiveDialogs),
    selected: Schema.Array(Schema.String),
    starting: Schema.Boolean,
  }),
  message: Message,
  reads: { toasts: { provider: ToastProvider, optional: true } },
  queries: {
    hub: repositoryQuery,
    runs: { query: LiveRuns, args: () => ({}) },
    shared: {
      query: ReadSharedCopies,
      args: ({ queries }) => {
        const fleet = currentFleet(queries.hub);
        const machines = fleet?.machines.filter(usesSharedArchive) ?? [];
        const count = fleet?.sharedArchiveCount ?? 0;
        const active = AsyncResult.isSuccess(queries.runs) ? queries.runs.value.active : [];

        return count === 0 || machines.length === 0
          ? undefined
          : { count, machines: machines.map(({ id }) => id), deleting: deletingIds(active) };
      },
    },
  },
})
  .make({
    init: () => ({ menu: null, dialog: null, selected: [], starting: false }),
    update: {
      Searched: ($, { query }) =>
        $.run(
          Router.patchSearch(AppRoute, $.props.route, { q: query || undefined }).pipe(
            Command.asNoop,
          ),
        ),
      ChoseMachine: ($, { machine }) =>
        $.run(
          Router.patchSearch(AppRoute, $.props.route, { machine: machine ?? undefined }).pipe(
            Command.asNoop,
          ),
        ),
      ChoseKind: ($, { kind }) =>
        $.run(
          Router.patchSearch(AppRoute, $.props.route, { kind: kind ?? undefined }).pipe(
            Command.asNoop,
          ),
        ),
      ClearedFilters: ($) =>
        $.run(
          Router.patchSearch(AppRoute, $.props.route, {
            machine: undefined,
            kind: undefined,
          }).pipe(Command.asNoop),
        ),
      ShowedAll: ($) => $.run(Router.replace(AppRoute, AppRoute.Archive()).pipe(Command.asNoop)),
      RetriedShared: ($) => $.run(retryShared.make({}).pipe(Command.asNoop)),
      ChangedMenu: ($, { change }) => $.evolve({ menu: changedMenu(change)($.model.menu) }),
      RequestedUnarchive: ($, { machineId, path }) =>
        $.model.starting
          ? $.evolve({ menu: null })
          : $.evolve({ menu: null, starting: true })
              .send(ToastProvider, actionStart.cleared)
              .run(
                startBatch({
                  _tag: "Targeted",
                  runs: [{ machineId, request: { _tag: "Unarchive", path } }],
                }),
              ),
      Started: ($) => $.evolve({ starting: false }),
      FailedToConfirm: ($, { error }) =>
        $.evolve({ starting: false }).send(ToastProvider, actionStart.failed(error.message)),
      OpenedDialog: ($, { dialog }) => $.evolve({ menu: null, dialog }),
      ClosedDialog: ($) => $.evolve({ dialog: null }),
      StartedDialog: ($) => $.evolve({ dialog: null, selected: [] }),
      ToggledCopy: ($, { id }) => {
        const { selected } = $.model;

        return $.evolve({
          selected: selected.includes(id)
            ? selected.filter((other) => other !== id)
            : [...selected, id],
        });
      },
      ClearedSelection: ($) => $.evolve({ selected: [] }),
    },
    view: (h, { menu, dialog, selected: chosen, starting }) => {
      const { hub, runs, shared } = h.queries;
      const fleet = currentFleet(hub);

      if (!fleet) {
        return waitingForHub(h, hub, "page", "Repositories");
      }

      const { q, machine, kind } = h.props.route.search;
      const active = AsyncResult.isSuccess(runs) ? runs.value.active : [];
      const deleting = deletingIds(active);
      const machines = fleet.machines.filter(usesSharedArchive);
      const savedCopies = fleet.sharedArchiveCount ?? 0;
      const reading = savedCopies > 0 && machines.length > 0;
      const copies = reading && AsyncResult.isSuccess(shared) ? shared.value : null;
      const entries = copies ?? [];
      const deleters = machines.filter(deletesSharedCopies);
      const deletable = deleters.length > 0;

      const local = archivedCheckouts(fleet).map((item) => ({
        kind: "local" as const,
        machineId: item.machine.id,
        words: [item.checkout.path],
        row: localRow(h, item, {
          starting,
          run: active.find(
            ({ request, machineId, path }) =>
              request._tag !== "DeleteArchive" &&
              machineId === item.machine.id &&
              path === item.checkout.path,
          ),
        }),
      }));

      const selectedEntries = entries.filter(
        ({ record }) => chosen.includes(record.id) && !deleting.includes(record.id),
      );

      const selected = selectedEntries.map(({ record }) => record.id);

      const saved = entries.map((entry) => ({
        kind: "shared" as const,
        machineId: entry.sourceId,
        words: [],
        row: sharedRow(h, entry, {
          machine: fleet.machines.find(({ id }) => id === entry.sourceId),
          deletingNow: deleting.includes(entry.record.id),
          deletable,
          selected,
        }),
      }));

      const all = [...local, ...saved].toSorted(
        (left, right) =>
          (right.row.at?.epochMilliseconds ?? 0) - (left.row.at?.epochMilliseconds ?? 0),
      );

      const shown = all.filter(
        (item) =>
          (machine === undefined || item.machineId === machine) &&
          (kind === undefined || item.kind === kind) &&
          matchesSearch(q, [
            item.row.name,
            item.row.origin,
            item.row.machineName,
            ...item.row.details,
            ...item.words,
          ]),
      );

      const failure = reading && AsyncResult.isFailure(shared) ? AsyncResult.error(shared) : null;
      const loadingShared = reading && copies === null && failure === null;

      const unreadable = `Couldn't read the ${plural(savedCopies, "copy", "copies")} in the shared archive.`;

      const describeShared = () => {
        if (savedCopies > 0 && machines.length === 0) {
          return `${unreadable} Connect a machine with the share mounted and Clean up allowed.`;
        }

        if (failure?._tag === "Some") {
          return `${unreadable} ${failure.value.message}`;
        }

        return loadingShared ? "Checking the shared archive…" : null;
      };

      const notice = describeShared();
      const hiddenCopies = selected.filter((id) => !shown.some(({ row }) => row.key === id)).length;

      const copiesToDelete = (chosenEntries: Array.NonEmptyReadonlyArray<SharedEntry>) => {
        const ids = chosenEntries.map(({ record }) => record.id);

        return Array.map(chosenEntries, (entry) => {
          const { matchingIds, checkoutMachines } = archiveCopies(fleet, entries, entry);

          return {
            record: entry.record,
            sourceName: entry.sourceName,
            checkoutMachines,
            matchingCopy: matchingIds.some((id) => !ids.includes(id) && !deleting.includes(id)),
          };
        });
      };

      const close = () => Message.ClosedDialog();
      const started = () => Message.StartedDialog();

      const openDialog = () => {
        if (dialog?._tag === "Trash") {
          const { machine: on, label, checkout } = dialog;

          return TrashCheckoutDialog(h, {
            key: "trash",
            props: { machine: on, label, checkout },
            onEmit: { Closed: close, Started: started },
          });
        }

        if (dialog?._tag === "Forget") {
          return ForgetCheckoutDialog(h, {
            key: "forget",
            props: dialog.reading,
            onEmit: { Closed: close },
          });
        }

        if (!dialog) {
          return null;
        }

        if (dialog._tag === "RestoreShared") {
          return RestoreArchiveDialog(h, {
            key: dialog.entry.record.id,
            props: { entry: dialog.entry, machines },
            onEmit: { Closed: close, Started: started },
          });
        }

        const removedElsewhere =
          copies !== null &&
          dialog.entries.some(({ record }) => !copies.some((copy) => copy.record.id === record.id));

        return removedElsewhere
          ? null
          : DeleteArchivesDialog(h, {
              key: "delete",
              props: { machines: deleters, copies: copiesToDelete(dialog.entries) },
              onEmit: { Closed: close, Started: started },
            });
      };

      return shelfPage(h, {
        name: "Archive",
        query: q,
        total: all.length,
        shown: shown.length,
        empty: savedCopies > 0 && copies === null ? null : "Nothing is archived.",
        filters: [
          ...(savedCopies > 0 || kind !== undefined
            ? [
                kindFilter({
                  names: kindNames,
                  kinds: ArchiveKind.literals,
                  present: all.map((item) => item.kind),
                  active: kind,
                  onChange: (value) => Message.ChoseKind({ kind: value }),
                }),
              ]
            : []),
          machineFilter({
            machines: fleet.machines,
            present: all.map(({ machineId }) => machineId),
            active: machine,
            onChange: (value) => Message.ChoseMachine({ machine: value }),
          }),
        ],
        onSearch: (query) => Message.Searched({ query }),
        onClearFilters: Message.ClearedFilters(),
        onShowAll: Message.ShowedAll(),
        actions: null,
        notice:
          notice === null
            ? null
            : h.div
                .attr("role", "status")
                .class("flex flex-wrap items-center gap-x-2 text-sm text-ink-muted")
                .children(
                  notice,
                  failure?._tag === "Some" &&
                    Button(h, {
                      tone: "quiet",
                      size: "compact",
                      className: "max-md:min-h-11",
                      disabled: shared.waiting,
                      focusableWhenDisabled: true,
                      onPress: Message.RetriedShared(),
                    }).children("Try again"),
                ),
        list: [
          shelfList(h, {
            label: "Archived repos",
            dated: "Archived",
            rows: shown.map(({ row }) => row),
            menu,
            onMenu: (change) => Message.ChangedMenu({ change }),
          }),
          Array.isArrayNonEmpty(selectedEntries) &&
            h.div
              .class(
                "bottom-actions sticky bottom-2 mt-auto flex flex-wrap items-center justify-end gap-2 rounded-xl border border-line bg-surface-raised p-3 text-sm shadow-lg max-md:[&_button]:min-h-11",
              )
              .children(
                h.p
                  .attr("role", "status")
                  .class("me-auto font-medium tabular-nums")
                  .children(
                    `${selected.length} selected`,
                    hiddenCopies > 0 && ` · ${hiddenCopies} hidden by filters`,
                  ),
                Button(h, { tone: "quiet", onPress: Message.ClearedSelection() }).children(
                  "Clear selection",
                ),
                Button(h, {
                  tone: "danger",
                  onPress: Message.OpenedDialog({
                    dialog: { _tag: "DeleteShared", entries: selectedEntries },
                  }),
                }).children(`Delete ${plural(selected.length, "copy", "copies")}…`),
              ),
        ],
        dialog: openDialog(),
      });
    },
  })
  .pipe(Component.provide([StartBatch.layer, ReadSharedCopies.layer]));
