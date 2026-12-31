import { Array as Arr, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { Archive } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { repositoryQuery } from "#/rpc/fleetQuery.ts";
import { LiveRuns } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { Icon } from "#/ui/Icon.ts";
import { plural } from "#/ui/plural.ts";
import { recoveryActions, recoveryDetails, recoveryRow } from "#/ui/recoveryRow.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { sectionBody, titleHeading } from "#/ui/sectionBand.ts";
import { SidebarPage } from "#/ui/SidebarLayout.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";
import { ActionRun } from "@fleetfrog/protocol/domain/activity";
import { linkedWorktrees } from "@fleetfrog/protocol/domain/archivePlan";
import { Checkout } from "@fleetfrog/protocol/domain/checkout";
import { Machine, machineLabel } from "@fleetfrog/protocol/domain/fleet";

import { machineBlocker } from "../actions/actionAvailability.ts";
import { describeActiveRunBriefly } from "../actions/actionCopy.ts";
import { actionStart, batchResults, StartBatch, startBatch } from "../actions/StartBatch.ts";
import { TrashCheckoutDialog } from "../cleanup/TrashCheckoutDialog.ts";
import { UnavailableCheckout } from "../repositories/UnavailableCheckout.ts";
import { archivedCheckouts, planUnarchive } from "./archiveAvailability.ts";
import { ArchiveLabel } from "./ArchiveLabel.ts";
import { SharedArchive, usesSharedArchive } from "./SharedArchive.ts";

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
  model: Schema.Struct({ pending: Schema.Boolean, trashing: Schema.NullOr(Entry) }),
  message: Message,
  reads: { toasts: { provider: ToastProvider, optional: true } },
})
  .make({
    init: () => ({ pending: false, trashing: null }),
    update: {
      RequestedUnarchive: ($) => {
        const { machine, checkout } = $.props.entry;

        return $.model.pending
          ? $.model
          : $.evolve({ pending: true })
              .send(ToastProvider, actionStart.cleared)
              .run(
                startBatch({
                  _tag: "Targeted",
                  runs: [
                    { machineId: machine.id, request: { _tag: "Unarchive", path: checkout.path } },
                  ],
                }),
              );
      },
      Started: ($) => $.evolve({ pending: false }),
      FailedToConfirm: ($, { error }) =>
        $.evolve({ pending: false }).send(ToastProvider, actionStart.failed(error.message)),
      RequestedTrash: ($) => $.evolve({ trashing: $.props.entry }),
      ClosedTrash: ($) => $.evolve({ trashing: null }),
    },
    view: (h, { trashing, pending }) => {
      const { entry, run } = h.props;
      const { machine, checkout, label } = entry;
      const plan = planUnarchive({ machine, checkout });
      const trashBlocked = machineBlocker(machine, "Trash");
      const git = checkout.status._tag === "Read" ? checkout.status.git : null;
      const lastCommit = git?.lastCommit ?? null;
      const { placement } = checkout;
      const worktrees = linkedWorktrees(checkout);

      return h.li.class(recoveryRow).children(
        Icon(h, Archive, "text-ink-muted max-md:mt-0.5"),
        h.div
          .class(recoveryDetails)
          .children(
            h.div
              .class("space-y-0.5")
              .children(
                ArchiveLabel(h, label, checkout.path, machine, machineLabel(machine)),
                h.p.class("font-mono text-xs break-all text-ink-muted").children(checkout.path),
                worktrees.length > 0 &&
                  h.p
                    .class("text-xs text-ink-muted")
                    .children(`With ${plural(worktrees.length, "linked worktree")}`),
              ),
            h.div
              .class("space-y-0.5 text-xs text-ink-muted")
              .children(
                h.p.children(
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
                !checkout.unavailable &&
                  plan._tag === "Ready" &&
                  h.p.children(
                    "Unarchives to ",
                    h.span.class("font-mono break-all").children(plan.destination),
                  ),
              ),
          ),
        h.div.class(recoveryActions).children(
          checkout.unavailable &&
            UnavailableCheckout(h, {
              key: checkout.path,
              props: { machineId: machine.id, path: checkout.path, scannedAt: checkout.scannedAt },
            }),
          run !== undefined &&
            h.span.class("text-sm text-sync").children(`${describeActiveRunBriefly(run)}…`),
          !checkout.unavailable &&
            run === undefined &&
            plan._tag === "Blocked" &&
            h.span.class("text-sm text-ink-muted").children(plan.reason),
          !checkout.unavailable &&
            run === undefined && [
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
            ],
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
    hub: repositoryQuery,
    runs: { query: LiveRuns, args: () => ({}) },
  },
}).make({
  init: () => null,
  update: () => null,
  view: (h) => {
    const { hub, runs } = h.queries;
    const fleet = AsyncResult.isSuccess(hub) ? hub.value.snapshot?.fleet : null;
    const active = AsyncResult.isSuccess(runs) ? runs.value.active : [];
    const machines = fleet?.machines.filter(usesSharedArchive) ?? [];
    const entries = fleet ? archivedCheckouts(fleet) : [];
    const shared = machines.length > 0 || Boolean(fleet?.sharedArchiveCount);

    const empty = shared
      ? "No local archives."
      : "Nothing is archived. Open a checkout in Repos and choose Archive.";

    return SidebarPage(h, {
      title: "Archive",
      parents: [{ label: "Repos", href: AppRoute.Repositories.href() }],
      content: [
        shared &&
          (Arr.isReadonlyArrayNonEmpty(machines)
            ? SharedArchive(h, {
                key: "shared",
                props: {
                  machines,
                  sources: fleet?.machines ?? [],
                  repositories: fleet?.repositories ?? [],
                  deleting: active.flatMap(({ request }) =>
                    request._tag === "DeleteArchive" ? [request.record.id] : [],
                  ),
                  count: fleet?.sharedArchiveCount ?? 0,
                },
              })
            : h.p
                .attr("role", "status")
                .class("mb-6 text-sm text-ink-muted")
                .children(
                  "Shared archive offline. Connect a machine with the share mounted and Clean up allowed.",
                )),
        fleet
          ? h.section.attr("aria-labelledby", "archived-checkouts").children(
              h.div
                .class(titleHeading)
                .children(
                  h.h2
                    .attr("id", "archived-checkouts")
                    .class("text-base font-semibold")
                    .children("Local archives"),
                ),
              entries.length === 0
                ? h.p
                    .key("empty")
                    .class(`px-4 py-3.5 text-sm text-ink-muted ${sectionBody}`)
                    .children(empty)
                : h.ul
                    .key("entries")
                    .class(sectionBody)
                    .children(
                      entries.map(({ repository, machine, checkout }) =>
                        ArchivedRow(h, {
                          key: `${machine.id}:${checkout.path}`,
                          props: {
                            entry: { label: repository.label, machine, checkout },
                            run: active.find(
                              (run) =>
                                run.request._tag !== "DeleteArchive" &&
                                run.machineId === machine.id &&
                                run.path === checkout.path,
                            ),
                          },
                        }),
                      ),
                    ),
            )
          : waitingForHub(h, h.queries.hub, "page", "Repositories"),
      ],
    }).class("mx-auto w-full max-w-repositories wrap-anywhere");
  },
});
