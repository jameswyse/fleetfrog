import { Array, Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { Archive, ArchiveRestore, FolderGit2, GitBranch, Trash2 } from "lucide";

import { AppRoute, TrashKind } from "#/app/routes.ts";
import { currentFleet, repositoryQuery } from "#/rpc/fleetQuery.ts";
import { LiveRuns } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { changedMenu, ContextMenuChange, OpenContextMenu } from "#/ui/ContextMenu.ts";
import { dateOnly } from "#/ui/dateFormats.ts";
import { formatBytes } from "#/ui/formatBytes.ts";
import { Icon } from "#/ui/Icon.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";
import { TrashTarget } from "@fleetfrog/protocol/domain/action";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { machineBlocker } from "../actions/actionAvailability.ts";
import { describeActiveRunBriefly } from "../actions/actionCopy.ts";
import { actionStart, batchResults, StartBatch, startBatch } from "../actions/StartBatch.ts";
import { shelfList, type ShelfRow } from "../repositories/shelf/shelfList.ts";
import {
  kindFilter,
  machineFilter,
  matchesSearch,
  shelfPage,
} from "../repositories/shelf/shelfPage.ts";
import { PurgeDialog, PurgeSelection, purgeSelection } from "./PurgeDialog.ts";
import { purgeableEntries, repositoryTrashRows, stayingInTrash } from "./repositoryTrashRows.ts";

import type { TrashEntry } from "@fleetfrog/protocol/domain/trashEntries";

const Message = UiSchema.TaggedEnum({
  ...batchResults,
  Searched: { query: Schema.String },
  ChoseMachine: { machine: Schema.NullOr(MachineId) },
  ChoseKind: { kind: Schema.NullOr(TrashKind) },
  ClearedFilters: {},
  ShowedAll: {},
  ChangedMenu: { change: ContextMenuChange },
  RequestedRestore: { machineId: MachineId, target: TrashTarget },
  RequestedPurge: { selection: PurgeSelection },
  ClosedPurge: {},
  StartedPurge: {},
});

const kindNames = { checkout: "Checkouts", branch: "Branches", stash: "Stashes" };

const kindOf = ({ item }: TrashEntry) =>
  item._tag === "Checkout" ? "checkout" : item._tag === "Branch" ? "branch" : "stash";

function describeEntry({ item, repositoryLabel }: TrashEntry) {
  if (item._tag === "Stash") {
    return {
      icon: Archive,
      name: item.stash.message,
      origin: repositoryLabel,
      originIsPath: false,
      details: ["Stash"],
      lastCommit: null,
    };
  }

  if (item._tag === "Branch") {
    return {
      icon: GitBranch,
      name: item.branch.name,
      origin: `${repositoryLabel} · ${item.branch.sha.slice(0, 7)} ${item.branch.subject}`,
      originIsPath: false,
      details: ["Branch"],
      lastCommit: null,
    };
  }

  const { checkout } = item;

  return {
    icon: FolderGit2,
    name: repositoryLabel,
    origin: checkout.originalPath,
    originIsPath: true,
    details: [
      ...(checkout.branch === null ? [] : [checkout.branch]),
      formatBytes(checkout.sizeBytes),
    ],
    lastCommit: checkout.lastCommit?.subject ?? null,
  };
}

export const RepositoryTrashPage = Html.component({
  name: "RepositoryTrashPage",
  props: Schema.Struct({ route: AppRoute.subset(["RepositoryTrash"]) }),
  model: Schema.Struct({
    menu: Schema.NullOr(OpenContextMenu),
    purging: Schema.NullOr(PurgeSelection),
    starting: Schema.Boolean,
  }),
  message: Message,
  reads: { toasts: { provider: ToastProvider, optional: true } },
  queries: {
    hub: repositoryQuery,
    runs: { query: LiveRuns, args: () => ({}) },
  },
})
  .make({
    init: () => ({ menu: null, purging: null, starting: false }),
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
      ShowedAll: ($) =>
        $.run(Router.replace(AppRoute, AppRoute.RepositoryTrash()).pipe(Command.asNoop)),
      ChangedMenu: ($, { change }) => $.evolve({ menu: changedMenu(change)($.model.menu) }),
      RequestedRestore: ($, { machineId, target }) =>
        $.model.starting
          ? $.evolve({ menu: null })
          : $.evolve({ menu: null, starting: true })
              .send(ToastProvider, actionStart.cleared)
              .run(
                startBatch({
                  _tag: "Targeted",
                  runs: [{ machineId, request: { _tag: "Restore", target } }],
                }),
              ),
      Started: ($) => $.evolve({ starting: false }),
      FailedToConfirm: ($, { error }) =>
        $.evolve({ starting: false }).send(ToastProvider, actionStart.failed(error.message)),
      RequestedPurge: ($, { selection }) => $.evolve({ menu: null, purging: selection }),
      ClosedPurge: ($) => $.evolve({ purging: null }),
      StartedPurge: ($) => $.evolve({ purging: null }),
    },
    view: (h, { menu, purging, starting }) => {
      const fleet = currentFleet(h.queries.hub);

      if (!fleet) {
        return waitingForHub(h, h.queries.hub, "page", "Repositories");
      }

      const { search } = h.props.route;
      const { q, machine, kind } = search;
      const all = repositoryTrashRows(fleet, h.queries.runs);

      const shown = all.filter(({ entry }) => {
        const { name, origin, details, lastCommit } = describeEntry(entry);

        return (
          (machine === undefined || entry.machine.id === machine) &&
          (kind === undefined || kindOf(entry) === kind) &&
          matchesSearch(q, [
            name,
            origin,
            ...details,
            lastCommit ?? "",
            entry.repositoryLabel,
            machineLabel(entry.machine),
          ])
        );
      });

      const purgeable = purgeableEntries(all);
      const narrowed = Boolean(q) || machine !== undefined || kind !== undefined;

      const rows = shown.map(
        ({ entry, run, problem, keptUntil }): ShelfRow<typeof Message.Type> => {
          const blocked = machineBlocker(entry.machine, "Restore");

          const status = (): ShelfRow<typeof Message.Type>["status"] => {
            if (run) {
              return { tone: "active", text: `${describeActiveRunBriefly(run)}…` };
            }

            if (problem !== null) {
              return { tone: "failed", text: `Couldn't delete it. ${problem}` };
            }

            return blocked === null ? null : { tone: "blocked", text: blocked };
          };

          const { lastCommit, ...described } = describeEntry(entry);

          return {
            key: entry.key,
            ...described,
            machine: entry.machine,
            machineName: machineLabel(entry.machine),
            note:
              [
                ...(keptUntil === null ? [] : [`Kept until ${dateOnly.format(keptUntil)}`]),
                ...(lastCommit === null ? [] : [lastCommit]),
              ].join(" · ") || null,
            status: status(),
            at: entry.deletedAt,
            menu: run
              ? []
              : [
                  [
                    {
                      kind: "action",
                      label: "Restore",
                      icon: Icon(h, ArchiveRestore),
                      disabled: blocked !== null || starting,
                      onPick: Message.RequestedRestore({
                        machineId: entry.machine.id,
                        target: entry.target,
                      }),
                    },
                  ],
                  [
                    {
                      kind: "action",
                      label: "Delete permanently",
                      icon: Icon(h, Trash2),
                      destructive: true,
                      opensDialog: true,
                      disabled: machineBlocker(entry.machine, "Purge") !== null,
                      onPick: Message.RequestedPurge({ selection: purgeSelection([entry]) }),
                    },
                  ],
                ],
          };
        },
      );

      return shelfPage(h, {
        name: "Trash",
        query: q,
        total: all.length,
        shown: shown.length,
        empty: "No deleted checkouts, branches or stashes.",
        filters: [
          kindFilter({
            names: kindNames,
            kinds: TrashKind.literals,
            present: all.map(({ entry }) => kindOf(entry)),
            active: kind,
            onChange: (value) => Message.ChoseKind({ kind: value }),
          }),
          machineFilter({
            machines: fleet.machines,
            present: all.map(({ entry }) => entry.machine.id),
            active: machine,
            onChange: (value) => Message.ChoseMachine({ machine: value }),
          }),
        ],
        onSearch: (query) => Message.Searched({ query }),
        onClearFilters: Message.ClearedFilters(),
        onShowAll: Message.ShowedAll(),
        actions:
          !narrowed && Array.isArrayNonEmpty(purgeable)
            ? [
                Button(h, {
                  tone: "danger",
                  className: "max-md:min-h-11",
                  onPress: Message.RequestedPurge({
                    selection: purgeSelection(purgeable, stayingInTrash(all)),
                  }),
                }).children("Empty Trash"),
              ]
            : null,
        notice: null,
        list: [
          shelfList(h, {
            label: "Deleted checkouts, branches and stashes",
            dated: "Deleted",
            rows,
            menu,
            onMenu: (change) => Message.ChangedMenu({ change }),
          }),
        ],
        dialog:
          purging &&
          PurgeDialog(h, {
            key: "purge",
            props: purging,
            onEmit: { Closed: () => Message.ClosedPurge(), Started: () => Message.StartedPurge() },
          }),
      });
    },
  })
  .pipe(Component.provide(StartBatch.layer));
