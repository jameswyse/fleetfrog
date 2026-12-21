import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { ArrowLeftRight, GitBranch, GitFork } from "lucide";

import { LiveRuns } from "#/rpc/Hub.ts";
import { folderName } from "#/ui/folderName.ts";
import { Icon } from "#/ui/Icon.ts";
import { Menu, menuItemClass } from "#/ui/Menu.ts";

import { hiddenTrashReason, switchSkipReason } from "../actions/actionAvailability.ts";
import { CheckoutActionProps, ready, submission } from "../actions/ActionForm.ts";
import { activeRunFor } from "../actions/runLookup.ts";
import { batchResults, StartBatch, startBatch } from "../actions/StartBatch.ts";
import { BranchState } from "./BranchState.ts";
import { branchesInOtherWorktrees, recentFirst } from "./branchTidying.ts";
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

const itemClass = `${menuItemClass} disabled:cursor-not-allowed disabled:opacity-60`;

function MenuItemIcon<M>(h: Html.H<M>, icon: View.Content<M>) {
  return h.span.attr("aria-hidden", "true").class("flex shrink-0 text-ink-muted").children(icon);
}

export const SwitchBranchMenu = Html.component({
  name: "SwitchBranchMenu",
  props: CheckoutActionProps,
  model: Schema.Struct({
    ...submission,
    open: Schema.Boolean,
    switching: Schema.NullOr(Schema.String),
  }),
  message: SwitchBranchMenuMessage,
  events: SwitchBranchMenuEvents,
  restore: false,
  queries: {
    runs: { query: LiveRuns, args: () => ({}) },
  },
})
  .make({
    init: () => ({ ...ready, open: false, switching: null }),
    update: {
      ChangedOpen: ($, { open }) => $.evolve({ open }),
      ChoseBranch: ($, { branch }) => {
        const { machine, checkout, git } = $.props;

        if ($.model.pending) {
          return $.model;
        }

        if (git.changed.total > 0) {
          return $.evolve({ open: false, switching: branch, error: null });
        }

        return $.evolve({ open: false, pending: true, error: null }).run(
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
        $.evolve({ ...ready, switching: null })
          .run(focusTrigger)
          .emit(SwitchBranchMenuEvents.Started({ batchId })),
      FailedToConfirm: ($, { error }) => $.evolve({ pending: false, error }),
    },
    view: (h, { open, switching, pending, error }) => {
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

      const reasons = new Map(
        free.map(({ name }) => [name, switchSkipReason(machine, checkout, name)]),
      );

      const [firstReason] = reasons.values();

      const sharedReason =
        firstReason !== undefined && [...reasons.values()].every((reason) => reason === firstReason)
          ? firstReason
          : null;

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
            "inline-flex min-h-8 items-center gap-1.5 rounded-md border border-line bg-surface px-2.5 text-[13px] font-medium text-ink hover:bg-surface-raised",
          trigger: [Icon(h, ArrowLeftRight, "size-4"), "Switch branch"],
          content: [
            h.div.class("max-h-80 overflow-y-auto").children(
              free.length > 0 &&
                h.p
                  .class("px-3 pt-2 pb-1 text-xs font-semibold text-ink-muted")
                  .children("Switch to"),
              sharedReason !== null &&
                h.p
                  .class("px-3 pb-2 text-xs text-ink-muted")
                  .children(`Switching isn't available: ${sharedReason}.`),
              free.map((branch) => {
                const reason = reasons.get(branch.name) ?? null;

                return h.button
                  .key(branch.name)
                  .attr("type", "button")
                  .class(itemClass)
                  .disabled(busy || reason !== null)
                  .attr("title", reason ?? undefined)
                  .on("click", SwitchBranchMenuMessage.ChoseBranch({ branch: branch.name }))
                  .children(
                    MenuItemIcon(h, Icon(h, GitBranch)),
                    h.span
                      .class("min-w-0 flex-1 truncate font-mono text-[13px]")
                      .children(h.span.class("sr-only").children("Switch to "), branch.name, " "),
                    BranchState(h, { branch, merged }),
                  );
              }),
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
                    `Show the worktree at ${path}, which has ${branch.name} checked out`,
                  )
                  .class(itemClass)
                  .disabled(!listed)
                  .attr("title", listed ? path : `FleetFrog doesn't list the worktree at ${path}.`)
                  .on("click", SwitchBranchMenuMessage.ChoseWorktree({ path }))
                  .children(
                    MenuItemIcon(h, Icon(h, GitFork)),
                    h.span
                      .class("min-w-0 flex-1 truncate font-mono text-[13px] text-ink-muted")
                      .children(branch.name),
                    h.span
                      .class(
                        `max-w-24 shrink-0 truncate text-xs ${listed ? "text-accent-text" : "text-ink-muted"}`,
                      )
                      .children(folderName(path)),
                  ),
              ),
            ),
          ],
        }),
        error !== null &&
          h.p.attr("role", "status").class("w-full text-sm text-danger").children(error.message),
        switching !== null &&
          SwitchBranchDialog(h, {
            key: switching,
            props: {
              machine,
              checkout,
              branch: switching,
              changedFiles: git.changed.total,
              discardUnavailable: hiddenTrashReason(repository, machine, checkout),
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
