import { Effect, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { Archive, Ellipsis, Trash2, Undo2 } from "lucide";

import { Hub } from "#/rpc/Hub.ts";
import { canRun } from "#/rpc/viewerRole.ts";
import { Button } from "#/ui/Button.ts";
import { Icon } from "#/ui/Icon.ts";
import { Menu } from "#/ui/Menu.ts";
import { MenuItem } from "#/ui/MenuItem.ts";
import { notice } from "#/ui/notice.ts";
import { RunId } from "@fleetfrog/protocol/domain/activity";
import { Checkout } from "@fleetfrog/protocol/domain/checkout";
import { Machine, Repository } from "@fleetfrog/protocol/domain/fleet";

import {
  discardSkipReason,
  machineBlocker,
  pullSkipReason,
  stashSkipReason,
} from "../../actions/actionAvailability.ts";
import { DiscardDialog } from "../../actions/DiscardDialog.ts";
import { activeRunFor } from "../../actions/runLookup.ts";
import { RunStateText } from "../../actions/RunStateText.ts";
import { actionStart, batchResults, StartBatch, startBatch } from "../../actions/StartBatch.ts";
import { StashDialog } from "../../actions/StashDialog.ts";
import { planArchive } from "../../archive/archiveAvailability.ts";
import { ArchiveDialog } from "../../archive/ArchiveDialog.ts";
import { usesSharedArchive } from "../../archive/SharedArchive.ts";
import { SwitchBranchMenu } from "../../branches/SwitchBranchMenu.ts";
import { RemoveWorktreeDialog } from "../../cleanup/RemoveWorktreeDialog.ts";
import { TrashCheckoutDialog } from "../../cleanup/TrashCheckoutDialog.ts";
import { keepActionFocus } from "./keepActionFocus.ts";
import { panelQueries, runsOf } from "./panelQueries.ts";

import type { ArchivePlan } from "@fleetfrog/protocol/domain/archivePlan";

const trigger = Html.ref("More actions for this checkout", "button");

const cancellation = notice("cancel-action");

const Props = Schema.Struct({
  repository: Repository,
  machine: Machine,
  checkout: Checkout,
  receivedAt: Schema.DateTimeUtc,
  phone: Schema.optionalKey(Schema.Boolean),
});

const Kind = Schema.Literals(["stash", "discard", "archive", "trash"]);
const Events = UiSchema.TaggedEnum({ ChosePath: { path: Schema.String } });

const CheckoutMessage = UiSchema.TaggedEnum({
  ...batchResults,
  RequestedAction: { action: Schema.Literals(["Fetch", "Pull"]) },
  ChangedMenu: { open: Schema.Boolean },
  RequestedDialog: { kind: Kind },
  ClosedDialog: {},
  ChosePath: { path: Schema.String },
  RequestedCancel: { runId: RunId },
  CancelAccepted: {},
  FailedToCancel: batchResults.FailedToConfirm,
});

class CancelRun extends Command.Service<CancelRun>()("web/CancelRun", {
  args: { runId: RunId },
  success: CheckoutMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ runId }) =>
          hub
            .write((client) => client.Cancel({ target: { _tag: "Run", runId } }), {
              task: "cancel the action",
            })
            .pipe(
              Effect.match({
                onSuccess: () => CheckoutMessage.CancelAccepted(),
                onFailure: (error) => CheckoutMessage.FailedToCancel({ error }),
              }),
            ),
    ),
  );
}

function archiveTarget({ repository, machine, checkout }: typeof Props.Type) {
  const worktree = checkout.worktree;

  return worktree._tag === "Linked"
    ? (repository.checkouts.find(
        (entry) => entry.machineId === machine.id && entry.checkout.path === worktree.mainPath,
      )?.checkout ?? null)
    : checkout;
}

function confirmation<M>(
  h: Html.H<M>,
  kind: typeof Kind.Type,
  target: typeof Props.Type,
  close: () => M,
) {
  const { repository, machine, checkout, receivedAt } = target;
  const onEmit = { Closed: close, Started: close };
  const linked = checkout.worktree._tag === "Linked" ? checkout.worktree.mainPath : null;

  if (kind === "stash" || kind === "discard") {
    if (checkout.status._tag !== "Read") {
      return null;
    }

    const props = { repository, machine, checkout, git: checkout.status.git };

    return kind === "stash"
      ? StashDialog(h, { key: kind, props, onEmit })
      : DiscardDialog(h, { key: kind, props, onEmit });
  }

  switch (kind) {
    case "archive": {
      const main = archiveTarget(target);

      return (
        main !== null &&
        ArchiveDialog(h, {
          key: kind,
          props: {
            repository,
            machine,
            receivedAt,
            checkout: main,
            fromWorktree: linked === null ? null : checkout.path,
          },
          onEmit,
        })
      );
    }

    case "trash":
      return linked === null
        ? TrashCheckoutDialog(h, {
            key: kind,
            props: { label: repository.label, machine, checkout },
            onEmit,
          })
        : RemoveWorktreeDialog(h, {
            key: kind,
            props: {
              machine,
              mainPath: linked,
              worktree: checkout.path,
            },
            onEmit,
          });

    default: {
      const _exhaustive: never = kind;

      return _exhaustive;
    }
  }
}

export const CheckoutActions = Html.component({
  name: "CheckoutActions",
  props: Props,
  model: Schema.Struct({
    pending: Schema.Boolean,
    menu: Schema.Boolean,
    dialog: Schema.NullOr(Kind),
    cancelling: Schema.Boolean,
  }),
  message: CheckoutMessage,
  events: Events,
  reads: { toasts: { provider: ToastProvider, optional: true } },
  queries: panelQueries,
})
  .make({
    init: () => ({ pending: false, menu: false, dialog: null, cancelling: false }),
    update: {
      ChangedMenu: ($, { open }) => $.evolve({ menu: open }),
      ChosePath: ($, { path }) => $.emit(Events.ChosePath({ path })),
      RequestedDialog: ($, { kind }) => $.evolve({ menu: false, dialog: kind }),
      ClosedDialog: ($) => {
        const closed = $.evolve({ dialog: null });

        return $.model.dialog === "stash" ||
          ($.model.dialog === "trash" &&
            $.props.checkout.worktree._tag === "Linked" &&
            !$.props.phone)
          ? closed
          : closed.run(HtmlCommand.focus(trigger, () => Component.noop));
      },
      RequestedAction: ($, { action }) => {
        if ($.model.pending) {
          return $.model;
        }

        const { machine, checkout, repository } = $.props;
        const scope = { _tag: "Checkout", machineId: machine.id, path: checkout.path } as const;

        return $.evolve({ pending: true })
          .send(ToastProvider, actionStart.cleared)
          .run(
            startBatch(
              action === "Fetch"
                ? { _tag: action, scope }
                : {
                    _tag: action,
                    scope,
                    targets: [
                      { machineId: machine.id, path: checkout.path, repositoryKey: repository.key },
                    ],
                  },
            ),
          );
      },
      Started: ($) => $.evolve({ pending: false }),
      FailedToConfirm: ($, { error }) =>
        $.evolve({ pending: false }).send(ToastProvider, actionStart.failed(error.message)),
      RequestedCancel: ($, { runId }) =>
        $.model.cancelling
          ? $.model
          : $.evolve({ cancelling: true })
              .send(ToastProvider, cancellation.cleared)
              .run(CancelRun.make({ runId })),
      CancelAccepted: ($) => $.evolve({ cancelling: false }),
      FailedToCancel: ($, { error }) =>
        $.evolve({ cancelling: false }).send(ToastProvider, cancellation.failed(error.message)),
    },
    view: (h, { pending, menu, dialog, cancelling }) => {
      const { repository, machine, checkout } = h.props;
      const runs = runsOf(h.queries.runs);
      const target = { machineId: machine.id, checkout };
      const active = activeRunFor(runs, target);

      const fetchBlocked = machineBlocker(machine, "Fetch");
      const pullBlocked = pullSkipReason(machine, checkout);
      const git = checkout.status._tag === "Read" ? checkout.status.git : null;
      const hasChanges = git !== null && git.changed.total + git.untracked.total > 0;
      const stashBlocked = stashSkipReason(machine, checkout);
      const discardBlocked = discardSkipReason(machine, checkout);
      const linked = checkout.worktree._tag === "Linked" ? checkout.worktree.mainPath : null;
      const main = archiveTarget(h.props);

      const archive: ArchivePlan =
        main === null
          ? {
              _tag: "Blocked",
              reason: `It's a linked worktree of ${linked}, which FleetFrog doesn't list, so it can't be archived from here`,
            }
          : planArchive({ machine, checkout: main });

      const archiveProblem =
        archive._tag === "Blocked" && !(main && usesSharedArchive(machine)) ? archive.reason : null;

      const trashBlocked = machineBlocker(machine, linked === null ? "Trash" : "RemoveWorktree");
      const busy = active !== undefined || pending;
      const remove = linked !== null && canRun(h.queries.session, "RemoveWorktree");
      const trash = canRun(h.queries.session, "Trash");
      const removeInMenu = h.props.phone && remove && trash;
      const open = (kind: typeof Kind.Type) => CheckoutMessage.RequestedDialog({ kind });

      const reason = (text: string | null) =>
        text !== null && h.p.class("px-3 pb-2 text-xs text-ink-muted").children(text, ".");

      return h.section
        .attr("aria-labelledby", "checkout-actions")
        .class("@container/checkout flex flex-col gap-2")
        .children(
          h.h3.attr("id", "checkout-actions").class("sr-only").children("Actions"),
          h.div.class("flex items-start gap-1.5").children(
            h.div.class("grid min-w-0 flex-1 *:[grid-area:1/1]").children(
              h.div
                .class(
                  "flex flex-wrap items-center gap-1.5 " +
                    (active === undefined ? "" : "invisible"),
                )
                .children(
                  Button(h, {
                    size: "compact",
                    className: "max-md:px-1.5",
                    disabled: busy || fetchBlocked !== null,
                    focusableWhenDisabled: pending,
                    onPress: CheckoutMessage.RequestedAction({ action: "Fetch" }),
                  }).children("Fetch"),
                  Button(h, {
                    size: "compact",
                    className: "max-md:px-1.5",
                    disabled: busy || pullBlocked !== null,
                    focusableWhenDisabled: pending,
                    onPress: CheckoutMessage.RequestedAction({ action: "Pull" }),
                  }).children("Pull"),
                  hasChanges &&
                    Button(h, {
                      size: "compact",
                      className: "max-md:px-1.5",
                      disabled: busy || stashBlocked !== null,
                      onPress: open("stash"),
                    }).children("Stash"),
                  git !== null &&
                    SwitchBranchMenu(h, {
                      key: JSON.stringify([machine.id, checkout.path]),
                      props: { repository, machine, checkout, git },
                      onEmit: {
                        SelectedWorktree: ({ path }) => CheckoutMessage.ChosePath({ path }),
                        Started: () => undefined,
                      },
                    }),
                  remove &&
                    !removeInMenu &&
                    Button(h, {
                      tone: "quiet",
                      size: "compact",
                      className: "max-md:px-1.5",
                      disabled: trashBlocked !== null || busy,
                      onPress: open("trash"),
                    }).children("Remove worktree…"),
                ),
              h.div
                .class(
                  "flex items-start gap-1.5 text-sm " +
                    (active === undefined ? "pointer-events-none" : ""),
                )
                .children(
                  h.div
                    .attr("role", "status")
                    .class("flex h-8 min-w-0 flex-1 items-center")
                    .children(active !== undefined && RunStateText(h, { run: active })),
                  active !== undefined &&
                    Button(h, {
                      tone: "quiet",
                      size: "compact",
                      className: "max-md:px-1.5",
                      disabled: cancelling,
                      focusableWhenDisabled: true,
                      onPress: CheckoutMessage.RequestedCancel({ runId: active.id }),
                    })
                      .key("cancel")
                      .onMount(keepActionFocus())
                      .children(cancelling ? "Cancelling…" : "Cancel"),
                ),
            ),
            trash &&
              Menu(h, {
                key: "more",
                label: "More actions for this checkout",
                triggerRef: trigger,
                open: menu,
                onOpenChange: (value) => CheckoutMessage.ChangedMenu({ open: value }),
                trigger: [Icon(h, Ellipsis, "size-4")],
                triggerClass:
                  "grid size-8 max-md:size-11 place-items-center rounded-md text-ink-muted hover:bg-surface hover:text-ink",
                content: [
                  hasChanges &&
                    MenuItem(h, Undo2, "Discard changes…", open("discard"), {
                      disabled: discardBlocked !== null || busy,
                    }).class("max-md:min-h-11"),
                  hasChanges && reason(discardBlocked),
                  MenuItem(h, Archive, "Archive…", open("archive"), {
                    disabled: archiveProblem !== null || busy,
                  }).class("max-md:min-h-11"),
                  reason(archiveProblem),
                  (linked === null || removeInMenu) &&
                    MenuItem(
                      h,
                      Trash2,
                      linked === null ? "Move to the trash…" : "Remove worktree…",
                      open("trash"),
                      {
                        disabled: trashBlocked !== null || busy,
                      },
                    ).class("max-md:min-h-11"),
                  linked === null && reason(trashBlocked),
                ],
              }),
          ),
          remove && trashBlocked !== fetchBlocked && reason(trashBlocked),
          (fetchBlocked ?? pullBlocked) !== null &&
            h.p
              .class("text-xs text-ink-muted")
              .children(
                fetchBlocked === null
                  ? `Pull isn't available: ${pullBlocked}.`
                  : `Actions aren't available: ${fetchBlocked}.`,
              ),
          fetchBlocked === null &&
            hasChanges &&
            stashBlocked !== null &&
            h.p
              .class("text-xs text-ink-muted")
              .children(`Stashing isn't available: ${stashBlocked}.`),
          dialog !== null && confirmation(h, dialog, h.props, () => CheckoutMessage.ClosedDialog()),
        );
    },
  })
  .pipe(Component.provide(StartBatch.layer), Component.provide(CancelRun.layer));
