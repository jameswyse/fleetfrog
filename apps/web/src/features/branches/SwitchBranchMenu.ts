import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { ArrowLeftRight, GitBranch, GitFork } from "lucide";

import { LiveRuns } from "#/rpc/Hub.ts";
import { folderName } from "#/ui/folderName.ts";
import { Icon } from "#/ui/Icon.ts";
import { Menu, menuItemClass } from "#/ui/Menu.ts";
import { recentFirst } from "@fleetfrog/protocol/domain/branchTidying";
import { branchesInOtherWorktrees } from "@fleetfrog/protocol/domain/switchEligibility";

import { switchSkipReason } from "../actions/actionAvailability.ts";
import { CheckoutActionProps } from "../actions/ActionForm.ts";
import { activeRunFor } from "../actions/runLookup.ts";
import { actionStart, batchResults, StartBatch, startBatch } from "../actions/StartBatch.ts";
import { BranchState } from "./BranchState.ts";
import { SwitchBranchDialog } from "./SwitchBranchDialog.ts";

import type { View } from "effect/ui";

import type { RunsSnapshot } from "@fleetfrog/protocol/domain/activity";

const triggerRef = Html.ref("Switch branch", "button");
const focusTrigger = HtmlCommand.focus(triggerRef, () => Component.noop);

const noRuns: RunsSnapshot = { active: [], activeBatches: [], latest: [] };

const SwitchBranchMenuMessage = UiSchema.TaggedEnum({
  ...batchResults,
  Closed: {},
  ChangedOpen: { open: Schema.Boolean },
  ChoseBranch: { branch: Schema.String },
  ChoseWorktree: { path: Schema.String },
});

export const SwitchBranchMenuEvents = UiSchema.TaggedEnum({
  Started: batchResults.Started,
  SelectedWorktree: { path: Schema.String },
});

const itemClass = `${menuItemClass} max-md:min-h-11 disabled:cursor-not-allowed disabled:opacity-60`;

function MenuItemIcon<M>(h: Html.H<M>, icon: View.Content<M>) {
  return h.span.attr("aria-hidden", "true").class("flex shrink-0 text-ink-muted").children(icon);
}

export const SwitchBranchMenu = Html.component({
  name: "SwitchBranchMenu",
  props: CheckoutActionProps,
  model: Schema.Struct({
    pending: Schema.Boolean,
    open: Schema.Boolean,
    switching: Schema.NullOr(Schema.String),
  }),
  message: SwitchBranchMenuMessage,
  events: SwitchBranchMenuEvents,
  reads: { toasts: { provider: ToastProvider, optional: true } },
  queries: {
    runs: { query: LiveRuns, args: () => ({}) },
  },
})
  .make({
    init: () => ({ pending: false, open: false, switching: null }),
    update: {
      ChangedOpen: ($, { open }) => $.evolve({ open }),
      ChoseBranch: ($, { branch }) => {
        const { machine, checkout, git } = $.props;

        if ($.model.pending) {
          return $.model;
        }

        if (git.changed.total > 0) {
          return $.evolve({ open: false, switching: branch });
        }

        return $.evolve({ open: false, pending: true })
          .send(ToastProvider, actionStart.cleared)
          .run(
            startBatch({
              _tag: "Targeted",
              runs: [
                {
                  machineId: machine.id,
                  request: {
                    _tag: "Switch",
                    path: checkout.path,
                    branch,
                    stashChanges: false,
                    discardChanges: false,
                  },
                },
              ],
            }),
          );
      },
      ChoseWorktree: ($, { path }) =>
        $.evolve({ open: false }).emit(SwitchBranchMenuEvents.SelectedWorktree({ path })),
      Closed: ($) => $.evolve({ switching: null }).run(focusTrigger),
      Started: ($, { batchId }) =>
        $.evolve({ pending: false, switching: null })
          .run(focusTrigger)
          .emit(SwitchBranchMenuEvents.Started({ batchId })),
      FailedToConfirm: ($, { error }) =>
        $.evolve({ pending: false }).send(ToastProvider, actionStart.failed(error.message)),
    },
    view: (h, { open, switching, pending }) => {
      const { repository, machine, checkout, git } = h.props;
      const current = git.head._tag === "Detached" ? null : git.head.name;
      const elsewhere = branchesInOtherWorktrees({ repository, machineId: machine.id, checkout });
      const merged = checkout.github?.mergedPullRequests ?? [];

      const others = git.branches.items
        .filter(({ name }) => name !== current)
        .toSorted(recentFirst);

      const free = others.filter(({ name }) => !elsewhere.has(name));
      const runs = AsyncResult.isSuccess(h.queries.runs) ? h.queries.runs.value : noRuns;
      const busy = pending || activeRunFor(runs, { machineId: machine.id, checkout }) !== undefined;

      const taken = others.flatMap((branch) => {
        const path = elsewhere.get(branch.name);

        return path === undefined
          ? []
          : [
              {
                branch,
                path,
                listed: repository.checkouts.some(
                  (entry) => entry.machineId === machine.id && entry.checkout.path === path,
                ),
              },
            ];
      });

      const [first] = free;
      const reason = first === undefined ? null : switchSkipReason(machine, checkout, first.name);

      if (others.length === 0) {
        return h.span.attr("hidden", "");
      }

      return h.div.class("contents").children(
        Menu(h, {
          key: "switch-branch",
          initialFocus: false,
          triggerRef,
          label: "Switch branch",
          open,
          onOpenChange: (next) => SwitchBranchMenuMessage.ChangedOpen({ open: next }),
          align: "start",
          triggerClass:
            "inline-flex min-h-8 items-center gap-1.5 rounded-md border border-line bg-surface px-2.5 text-[0.8125rem] font-medium text-ink hover:bg-surface-raised max-md:min-h-11 max-md:justify-center max-md:@max-[18rem]/checkout:w-11 max-md:@max-[18rem]/checkout:px-0",
          trigger: [
            Icon(h, ArrowLeftRight, "size-4"),
            h.span
              .class("max-md:@max-[18rem]/checkout:sr-only")
              .children("Switch", h.span.class("max-md:sr-only").children(" branch")),
          ],
          content: [
            h.div.class("max-h-80 overflow-y-auto").children(
              free.length > 0 &&
                h.p
                  .class("px-3 pt-2 pb-1 text-xs font-semibold text-ink-muted")
                  .children("Switch to"),
              reason !== null &&
                h.p
                  .class("px-3 pb-2 text-xs text-ink-muted")
                  .children(`Switching isn't available: ${reason}.`),
              free.map((branch) =>
                h.button
                  .key(branch.name)
                  .attr("type", "button")
                  .class(itemClass)
                  .disabled(busy || reason !== null)
                  .on("click", SwitchBranchMenuMessage.ChoseBranch({ branch: branch.name }))
                  .children(
                    MenuItemIcon(h, Icon(h, GitBranch)),
                    h.span
                      .class("min-w-0 flex-1 font-mono text-[0.8125rem] wrap-anywhere")
                      .children(h.span.class("sr-only").children("Switch to "), branch.name, " "),
                    BranchState(h, { branch, merged }),
                  ),
              ),
              taken.length > 0 &&
                h.p
                  .class("px-3 pt-2 pb-1 text-xs font-semibold text-ink-muted")
                  .children("Checked out in another worktree"),
              taken.map(({ branch, path, listed }) =>
                h.button
                  .key(branch.name)
                  .attr("type", "button")
                  .attr(
                    "aria-label",
                    listed
                      ? `Show the worktree at ${path}, which has ${branch.name} checked out`
                      : `${branch.name} is checked out at ${path}, which FleetFrog doesn't list`,
                  )
                  .class(itemClass)
                  .disabled(!listed)
                  .attr("title", path)
                  .on("click", SwitchBranchMenuMessage.ChoseWorktree({ path }))
                  .children(
                    MenuItemIcon(h, Icon(h, GitFork)),
                    h.span
                      .class("min-w-0 flex-1 text-ink-muted")
                      .children(
                        h.span
                          .class("block font-mono text-[0.8125rem] wrap-anywhere")
                          .children(branch.name),
                        !listed &&
                          h.span
                            .class("block text-xs")
                            .children("FleetFrog doesn't list this worktree."),
                      ),
                    h.span
                      .class(
                        `max-w-28 shrink-0 text-end text-xs wrap-anywhere ${listed ? "text-accent-text" : "text-ink-muted"}`,
                      )
                      .children(folderName(path)),
                  ),
              ),
            ),
          ],
        }),
        switching !== null &&
          SwitchBranchDialog(h, {
            key: switching,
            props: {
              machine,
              checkout,
              branch: switching,
              changedFiles: git.changed.total,
            },
            onEmit: {
              Closed: () => SwitchBranchMenuMessage.Closed(),
              Started: ({ batchId }) => SwitchBranchMenuMessage.Started({ batchId }),
            },
          }),
      );
    },
  })
  .pipe(Component.provide(StartBatch.layer));
