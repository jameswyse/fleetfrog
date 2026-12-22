import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Archive } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { LiveFleet, LiveRuns } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { Icon } from "#/ui/Icon.ts";
import { MachineGlyph } from "#/ui/machineIcons/MachineIcon.ts";
import { plural } from "#/ui/plural.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { SidebarPage } from "#/ui/SidebarLayout.ts";
import { ActionRun } from "@fleetfrog/protocol/domain/activity";
import { Checkout } from "@fleetfrog/protocol/domain/checkout";
import { Machine, machineLabel, type Fleet } from "@fleetfrog/protocol/domain/fleet";

import { machineBlocker } from "../actions/actionAvailability.ts";
import { describeActiveRunBriefly } from "../actions/actionCopy.ts";
import { ready, submission } from "../actions/ActionForm.ts";
import { StartBatch, batchResults, startBatch } from "../actions/StartBatch.ts";
import { linkedWorktrees, planUnarchive } from "../archive/archiveAvailability.ts";
import { TrashCheckoutDialog } from "./TrashCheckoutDialog.ts";

function archivedEntries(fleet: Fleet) {
  const machines = new Map(fleet.machines.map((machine) => [machine.id, machine]));

  return fleet.archive.flatMap((repository) =>
    repository.checkouts.flatMap(({ machineId, checkout }) => {
      const machine = machines.get(machineId);

      return machine === undefined || checkout.worktree._tag === "Linked"
        ? []
        : [{ repository, machine, checkout }];
    }),
  );
}

const Entry = Schema.Struct({ machine: Machine, label: Schema.String, checkout: Checkout });

const Message = UiSchema.TaggedEnum({
  ...batchResults,
  RequestedUnarchive: {},
  RequestedTrash: {},
  ClosedTrash: {},
});

const ArchivedRow = Html.component({
  name: "ArchivedRow",
  props: Schema.Struct({ entry: Entry, run: Schema.UndefinedOr(ActionRun) }),
  model: Schema.Struct({ ...submission, trashing: Schema.NullOr(Entry) }),
  message: Message,
})
  .make({
    init: () => ({ ...ready, trashing: null }),
    update: {
      RequestedUnarchive: ($) => {
        const { machine, checkout } = $.props.entry;

        return $.model.pending
          ? $.model
          : $.evolve({ pending: true, error: null }).run(
              startBatch({
                _tag: "Targeted",
                runs: [
                  { machineId: machine.id, request: { _tag: "Unarchive", path: checkout.path } },
                ],
              }),
            );
      },
      Started: ($) => $.evolve(ready),
      FailedToConfirm: ($, { error }) => $.evolve({ pending: false, error }),
      RequestedTrash: ($) => $.evolve({ trashing: $.props.entry }),
      ClosedTrash: ($) => $.evolve({ trashing: null }),
    },
    view: (h, { trashing, pending, error }) => {
      const { entry, run } = h.props;
      const { machine, checkout, label } = entry;
      const plan = planUnarchive({ machine, checkout });
      const trashBlocked = machineBlocker(machine, "Trash");
      const git = checkout.status._tag === "Read" ? checkout.status.git : null;
      const lastCommit = git?.lastCommit ?? null;
      const { placement } = checkout;
      const worktrees = linkedWorktrees(checkout);

      return h.li.class("flex flex-wrap items-start gap-x-4 gap-y-2 px-4 py-3").children(
        Icon(h, Archive, "mt-0.5 text-ink-muted"),
        h.div
          .class("min-w-0 flex-1 space-y-0.5 wrap-anywhere max-md:basis-48")
          .children(
            h.p
              .class("flex flex-wrap items-center gap-x-1.5 text-sm")
              .children(
                h.span.class("font-medium").children(label),
                h.span.class("text-ink-muted").children("on"),
                MachineGlyph(h, { key: machine.id + checkout.path, machine }),
                h.span.children(machineLabel(machine)),
              ),
            h.p.class("font-mono text-xs break-all text-ink-muted").children(checkout.path),
            worktrees.length > 0 &&
              h.p
                .class("text-xs text-ink-muted")
                .children(`With ${plural(worktrees.length, "linked worktree")}`),
            h.p
              .class("text-xs text-ink-muted")
              .children(
                placement._tag === "Archive" &&
                  placement.archivedAt !== null &&
                  h.span.children(
                    "Archived ",
                    RelativeTime(h, { key: "archived", props: { at: placement.archivedAt } }),
                    lastCommit !== null && " · ",
                  ),
                lastCommit !== null &&
                  h.span.children(
                    "last commit ",
                    RelativeTime(h, { key: "commit", props: { at: lastCommit.committedAt } }),
                    git?.head._tag === "Branch" &&
                      h.span.children(" on ", h.span.class("font-mono").children(git.head.name)),
                  ),
              ),
            plan._tag === "Ready" &&
              h.p
                .class("text-xs text-ink-muted")
                .children(
                  "Unarchiving moves it to ",
                  h.span.class("font-mono break-all").children(plan.destination),
                  ", or with a number added if something is there now",
                ),
            h.p
              .attr("role", "status")
              .class("text-xs text-danger empty:hidden")
              .children(error?.message),
          ),
        run !== undefined &&
          h.span.class("text-sm text-sync").children(`${describeActiveRunBriefly(run)}…`),
        run === undefined &&
          plan._tag === "Blocked" &&
          h.span.class("text-sm text-ink-muted").children(plan.reason),
        run === undefined &&
          h.div.class("flex flex-wrap gap-2").children(
            plan._tag === "Ready" &&
              Button(h, { disabled: pending, onPress: Message.RequestedUnarchive() }).children(
                "Unarchive",
              ),
            Button(h, {
              tone: "quiet",
              disabled: trashBlocked !== null,
              onPress: Message.RequestedTrash(),
            })
              .attr("title", trashBlocked ?? undefined)
              .children("Move to the trash…"),
          ),
        trashing !== null &&
          TrashCheckoutDialog(h, {
            key: "trash",
            props: trashing,
            onEmit: { Closed: () => Message.ClosedTrash(), Started: () => Message.ClosedTrash() },
          }),
      );
    },
  })
  .pipe(Component.provide(StartBatch.layer));

export const ArchivePage = Html.component({
  name: "ArchivePage",
  props: Schema.Struct({ route: AppRoute.subset(["Archive"]) }),
  model: Schema.Null,
  message: Schema.Never,
  queries: {
    hub: { query: LiveFleet, args: () => ({}) },
    runs: { query: LiveRuns, args: () => ({}) },
  },
}).make({
  init: () => null,
  update: () => null,
  view: (h) => {
    const { hub, runs } = h.queries;
    const fleet = AsyncResult.isSuccess(hub) ? hub.value.snapshot?.fleet : null;
    const active = AsyncResult.isSuccess(runs) ? runs.value.active : [];
    const entries = fleet ? archivedEntries(fleet) : [];

    return SidebarPage(h, {
      title: "Archive",
      content: [
        fleet &&
          h.p
            .class("max-w-prose text-sm text-ink-muted")
            .children(
              fleet.machines.some(({ archiveFolder }) => archiveFolder !== null)
                ? "Checkouts in each machine's Archive folder. They stay on disk but leave the Repos page. Archive one from its checkout panel."
                : h.span.children(
                    "Archiving is off. ",
                    h.a
                      .attr("href", AppRoute.Fleet.href())
                      .class("text-accent-text underline-offset-2 hover:underline")
                      .children("Set an Archive folder"),
                    " on a machine to move checkouts you no longer work on out of its repository folders.",
                  ),
            ),
        !fleet &&
          h.p.class("py-16 text-center text-sm text-ink-muted").children("Waiting for the hub…"),
        fleet &&
          entries.length === 0 &&
          h.div
            .class("rounded-xl border border-dashed border-line px-6 py-10 text-center text-sm")
            .children(
              h.p.class("font-medium").children("Nothing is archived"),
              h.p.class("mt-1 text-ink-muted").children("Archived checkouts appear here."),
            ),
        entries.length > 0 &&
          h.ul.class("divide-y divide-line rounded-xl border border-line bg-surface").children(
            entries.map(({ repository, machine, checkout }) =>
              ArchivedRow(h, {
                key: `${machine.id}:${checkout.path}`,
                props: {
                  entry: { label: repository.label, machine, checkout },
                  run: active.find(
                    (run) => run.machineId === machine.id && run.path === checkout.path,
                  ),
                },
              }),
            ),
          ),
      ],
    });
  },
});
