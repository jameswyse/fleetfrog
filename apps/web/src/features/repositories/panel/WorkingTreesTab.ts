import { Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";

import { canRun } from "#/rpc/viewerRole.ts";
import { Button } from "#/ui/Button.ts";
import { folderName } from "#/ui/folderName.ts";
import { ActionRequest } from "@fleetfrog/protocol/domain/action";
import { Machine, Repository, machineLabel } from "@fleetfrog/protocol/domain/fleet";
import {
  outlineCell,
  workingTreesOf,
  type CloneOutline,
} from "@fleetfrog/protocol/domain/workingTrees";

import { machineBlocker } from "../../actions/actionAvailability.ts";
import { CheckoutActionProps } from "../../actions/ActionForm.ts";
import { confirmation } from "../../actions/confirmation.ts";
import { PullDialog } from "../../actions/PullDialog.ts";
import { actionStart, batchResults, StartBatch, startBatch } from "../../actions/StartBatch.ts";
import { TidyBranchesDialog } from "../../branches/TidyBranchesDialog.ts";
import { CleanUpWorktreesDialog } from "../../cleanup/CleanUpWorktreesDialog.ts";
import { RemoveWorktreeDialog } from "../../cleanup/RemoveWorktreeDialog.ts";
import { ReviewProps } from "../../cleanup/worktreeReview.ts";
import { cellFor } from "../cellSummary.ts";
import { panelQueries, runsOf } from "./panelQueries.ts";
import { ParkedBranches } from "./ParkedBranches.ts";
import { StashesSection } from "./StashesSection.ts";
import { SuggestedActions } from "./SuggestedActions.ts";
import { WorkingTreeOutline } from "./WorkingTreeOutline.ts";

const paths = { path: Schema.String };

const Group = Schema.Struct({
  clone: Schema.String,
  kind: Schema.Literals(["Finished", "RemoteGone"]),
  open: Schema.Boolean,
});

const FastForwardDialog = confirmation(
  "FastForwardDialog",
  Schema.Struct({ machine: Machine, request: ActionRequest.cases.FastForward }),
  (h, { machine, request }) => ({
    title: `Fast-forward ${request.branch.name}?`,
    body: [
      h.p(
        `Move this local branch on ${machineLabel(machine)} to its recorded upstream, ${request.upstream}. Working trees stay as they are. Fetch first if you need the latest remote commits.`,
      ),
    ],
    action: {
      label: "Fast-forward branch",
      request: { _tag: "Targeted", runs: [{ machineId: machine.id, request }] },
    },
  }),
);

const Dialog = Schema.TaggedUnion({
  FastForward: { request: ActionRequest.cases.FastForward },
  PullAll: {},
  Remove: { mainPath: Schema.String, worktree: Schema.String },
  CleanUp: { worktrees: ReviewProps.fields.worktrees },
  Tidy: {
    checkout: CheckoutActionProps.fields.checkout,
    git: CheckoutActionProps.fields.git,
    initiallyChosen: Schema.optionalKey(Schema.Array(Schema.String)),
  },
});

const TreeEvents = UiSchema.TaggedEnum({ ChosePath: paths });

const TreeMessage = UiSchema.TaggedEnum({
  ...batchResults,
  RequestedPull: paths,
  ChosePath: paths,
  CollapsedTree: {},
  ChangedPath: {},
  ToggledGroup: Group.fields,
  OpenedDialog: { dialog: Dialog },
  ClosedDialog: {},
});

function finishedWorktrees(clones: ReadonlyArray<CloneOutline>) {
  return clones.flatMap((clone) =>
    clone.anchor === null
      ? []
      : clone.linked.flatMap(({ path, branch, git, lifecycle }) =>
          lifecycle._tag !== "Finished" ||
          branch === null ||
          git === null ||
          git.lastCommit === null
            ? []
            : [{ mainPath: clone.path, path, branch, sha: git.lastCommit.sha }],
        ),
  );
}

const expanded = { collapsed: false, groups: [] };

export const WorkingTreesTab = Html.component({
  name: "WorkingTreesTab",
  props: Schema.Struct({
    repository: Repository,
    machine: Machine,
    receivedAt: Schema.DateTimeUtc,
    ignoredBranches: Schema.Array(Schema.String),
    selectedPath: Schema.String,
  }),
  model: Schema.Struct({
    pending: Schema.Boolean,
    collapsed: Schema.Boolean,
    groups: Schema.Array(Group),
    dialog: Schema.NullOr(Dialog),
  }),
  queries: panelQueries,
  message: TreeMessage,
  events: TreeEvents,
  reads: { toasts: { provider: ToastProvider, optional: true } },
})
  .make({
    init: () => ({ pending: false, ...expanded, dialog: null }),
    onPropsChange: (next, prev) =>
      next.selectedPath !== prev.selectedPath ? TreeMessage.ChangedPath() : undefined,
    update: {
      ChangedPath: ($) => $.evolve(expanded),
      ChosePath: ($, { path }) => $.evolve(expanded).emit(TreeEvents.ChosePath({ path })),
      CollapsedTree: ($) => $.evolve({ collapsed: true }),
      ToggledGroup: ($, { clone, kind, open }) =>
        $.evolve({
          groups: (groups) => [
            ...groups.filter((group) => group.clone !== clone || group.kind !== kind),
            { clone, kind, open },
          ],
        }),
      OpenedDialog: ($, { dialog }) => $.evolve({ dialog }),
      ClosedDialog: ($) => $.evolve({ dialog: null }),
      RequestedPull: ($, { path }) =>
        $.model.pending
          ? $.model
          : $.evolve({ pending: true })
              .send(ToastProvider, actionStart.cleared)
              .run(
                startBatch({
                  _tag: "Pull",
                  targets: [
                    { machineId: $.props.machine.id, repositoryKey: $.props.repository.key, path },
                  ],
                  scope: { _tag: "Checkout", machineId: $.props.machine.id, path },
                }),
              ),
      Started: ($) => $.evolve({ pending: false }),
      FailedToConfirm: ($, { error }) =>
        $.evolve({ pending: false }).send(ToastProvider, actionStart.failed(error.message)),
    },
    view: (h, model) => {
      const { machine, repository, selectedPath, ignoredBranches } = h.props;
      const cell = cellFor(repository, machine.id);

      if (cell === null) {
        return h.div;
      }

      const clones = outlineCell({ entries: cell.entries, ignoredBranches });
      const treeCount = clones.flatMap(workingTreesOf).length;
      const mayRemove = canRun(h.queries.session, "RemoveWorktree");
      const mayDelete = canRun(h.queries.session, "DeleteBranches");

      const canClean =
        mayRemove &&
        mayDelete &&
        machineBlocker(machine, "RemoveWorktree") === null &&
        machineBlocker(machine, "DeleteBranches") === null;

      const finished = finishedWorktrees(clones);

      const cleanUp = (worktrees: typeof finished) =>
        canClean && worktrees.length > 0
          ? {
              count: worktrees.length,
              onPress: TreeMessage.OpenedDialog({ dialog: { _tag: "CleanUp", worktrees } }),
            }
          : null;

      const expandedPath = model.collapsed ? null : selectedPath;
      const choose = (path: string) => TreeMessage.ChosePath({ path });
      const { dialog } = model;
      const close = () => TreeMessage.ClosedDialog();

      return h.div.class("space-y-5").children(
        treeCount > 1 &&
          canRun(h.queries.session, "Pull") &&
          Button(h, {
            onPress: TreeMessage.OpenedDialog({ dialog: { _tag: "PullAll" } }),
          }).children("Pull working trees"),
        SuggestedActions(h, {
          machine,
          clones,
          onChoosePath: choose,
          cleanUp: cleanUp(finished),
          runs: runsOf(h.queries.runs),
          pending: model.pending,
          onPull: (path) => TreeMessage.RequestedPull({ path }),
        }),
        clones.map((clone) =>
          h.div
            .key(clone.path)
            .class("space-y-5")
            .children(
              WorkingTreeOutline(h, {
                receivedAt: h.props.receivedAt,
                repository,
                machine,
                clone,
                title:
                  clones.length > 1
                    ? `Clone in ${folderName(clone.path)}`
                    : treeCount > 1
                      ? "Working trees"
                      : null,
                selectedPath,
                expandedPath,
                groupOverrides: (kind) =>
                  model.groups.find((group) => group.clone === clone.path && group.kind === kind)
                    ?.open,
                onTogglePath: (path) =>
                  path === expandedPath ? TreeMessage.CollapsedTree() : choose(path),
                onToggleGroup: (kind, open) =>
                  TreeMessage.ToggledGroup({ clone: clone.path, kind, open }),
                onChoosePath: choose,
                onCleanUp:
                  cleanUp(finished.filter((tree) => tree.mainPath === clone.path))?.onPress ?? null,
                onRemove: mayRemove
                  ? (target) => TreeMessage.OpenedDialog({ dialog: { _tag: "Remove", ...target } })
                  : null,
              }),
              ParkedBranches(h, {
                repository,
                machine,
                clone,
                ignoredBranches,
                onFastForward: canRun(h.queries.session, "FastForward")
                  ? (path, { name, commit, upstream }) =>
                      TreeMessage.OpenedDialog({
                        dialog: {
                          _tag: "FastForward",
                          request: {
                            _tag: "FastForward",
                            path,
                            repositoryKey: repository.key,
                            branch: { name, sha: commit },
                            upstream,
                          },
                        },
                      })
                  : null,
                onTidy:
                  mayDelete && !clone.anchor?.checkout.unavailable
                    ? ({ checkout, git }, selection) =>
                        TreeMessage.OpenedDialog({
                          dialog: {
                            _tag: "Tidy",
                            checkout,
                            git,
                            ...selection,
                          },
                        })
                    : null,
              }),
              clone.anchor !== null &&
                clone.anchor.git.stashes.total > 0 &&
                StashesSection(h, {
                  key: clone.anchor.checkout.path,
                  props: { repository, machine, ...clone.anchor },
                }),
            ),
        ),
        dialog !== null &&
          Dialog.match(dialog, {
            FastForward: ({ request }) =>
              FastForwardDialog(h, {
                key: "fast-forward",
                props: { machine, request },
                onEmit: { Closed: close, Started: close },
              }),
            PullAll: () =>
              PullDialog(h, {
                key: "pull-all",
                props: {
                  fleet: { machines: [machine], repositories: [repository] },
                  scope: { _tag: "Repository", repositoryKey: repository.key },
                  checkedOnly: true,
                },
                onEmit: { Closed: close, Started: close },
              }),
            CleanUp: ({ worktrees }) =>
              CleanUpWorktreesDialog(h, {
                key: "cleanup",
                props: { machine, worktrees, finished },
                onEmit: { Closed: close },
              }),
            Remove: ({ mainPath, worktree }) =>
              RemoveWorktreeDialog(h, {
                key: "remove",
                props: { machine, mainPath, worktree },
                onEmit: { Closed: close, Started: close },
              }),
            Tidy: (props) =>
              TidyBranchesDialog(h, {
                key: "tidy",
                props: { ...props, repository, machine, ignoredBranches },
                onEmit: { Closed: close, Started: close },
              }),
          }),
      );
    },
  })
  .pipe(Component.provide(StartBatch.layer));
