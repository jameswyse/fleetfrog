import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";

import { canRun, isAdmin } from "#/rpc/viewerRole.ts";
import { Button } from "#/ui/Button.ts";
import { folderName } from "#/ui/folderName.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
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
import { LiveDiskUse } from "../../fleet/diskUse.ts";
import { shownTab } from "../../fleet/machineTabs.ts";
import { revealCurrent } from "../../overview/OverviewSidebar.ts";
import { phoneWidth } from "../../overview/phoneDetails.ts";
import { cellFor } from "../cellSummary.ts";
import { folderSize } from "../folderSize.ts";
import { panelQueries, runsOf } from "./panelQueries.ts";
import { ParkedBranches } from "./ParkedBranches.ts";
import { StashesSection } from "./StashesSection.ts";
import { SuggestedActions } from "./SuggestedActions.ts";
import { WorkingTreeDetail } from "./WorkingTreeDetail.ts";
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
  ShowList: {},
  Resized: { phone: Schema.Boolean },
  ToggledDetails: {},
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

const detail = Html.ref("Selected folder", "h3");
const list = Html.ref("Working trees", "div");
const expanded = { groups: [], details: false };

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
    phone: Schema.Boolean,
    details: Schema.Boolean,
    pending: Schema.Boolean,
    groups: Schema.Array(Group),
    dialog: Schema.NullOr(Dialog),
  }),
  queries: {
    ...panelQueries,
    disk: {
      query: LiveDiskUse,
      args: ({ queries, props }) =>
        isAdmin(queries.session) && shownTab(props.machine, "disk")
          ? { machineId: props.machine.id }
          : undefined,
    },
  },
  message: TreeMessage,
  events: TreeEvents,
  reads: { toasts: { provider: ToastProvider, optional: true } },
})
  .make({
    init: () => ({ phone: false, pending: false, ...expanded, dialog: null }),
    subscriptions: () => [
      HtmlSubscription.onMediaQuery(phoneWidth, (phone) => TreeMessage.Resized({ phone })),
    ],
    onPropsChange: (next, prev) =>
      next.selectedPath !== prev.selectedPath ? TreeMessage.ChangedPath() : undefined,
    update: {
      Resized: ($, { phone }) => $.evolve({ phone }),
      ToggledDetails: ($) => $.evolve({ details: !$.model.details }),
      ChangedPath: ($) => $.evolve(expanded),
      ChosePath: ($, { path }) =>
        $.evolve(expanded)
          .emit(TreeEvents.ChosePath({ path }))
          .run(HtmlCommand.focus(detail, () => Component.noop)),
      ShowList: ($) => $.run(HtmlCommand.focus(list, () => Component.noop)),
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

      const { dialog } = model;
      const close = () => TreeMessage.ClosedDialog();

      const opened =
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
        });

      const clone = clones.find((item) =>
        workingTreesOf(item).some((tree) => tree.path === selectedPath),
      );

      const tree = clone && workingTreesOf(clone).find((item) => item.path === selectedPath);
      const choose = (path: string) => TreeMessage.ChosePath({ path });
      const disk = AsyncResult.getOrElse(h.queries.disk, () => null);
      const latest = disk?._tag === "Failed" ? null : disk?.value.latest;
      const sizes = new Map(latest?.checkouts.map((use) => [use.path, use]));
      const use = sizes.get(selectedPath);

      return h.div
        .class(
          "grid items-start gap-5 lg:grid-cols-[minmax(20rem,2fr)_minmax(0,3fr)] max-md:[&_button]:min-h-[44px] max-md:[&_button]:min-w-[44px]",
        )
        .children(
          clone &&
            tree?.entry &&
            h.div.class("min-w-0 space-y-4 lg:col-start-2 lg:row-start-1").children(
              h.section
                .attr("aria-label", "Selected folder")
                .class("rounded-xl border border-line bg-surface")
                .children(
                  h.div
                    .class("flex flex-wrap items-center justify-between gap-2 px-4 py-3")
                    .children(
                      h.div.class("min-w-0").children(
                        h.p
                          .class("text-xs text-ink-muted")
                          .children(tree.kind === "Main" ? "Main copy" : "Worktree"),
                        h.h3
                          .ref(detail)
                          .attr("tabindex", "-1")
                          .class("text-lg font-semibold wrap-anywhere")
                          .children(tree.branch ?? folderName(tree.path)),
                      ),
                      use &&
                        latest &&
                        h.div.class("text-end text-sm tabular-nums").children(
                          h.div.class("font-semibold").children(folderSize(use)),
                          h.div.class("text-xs text-ink-muted").children(
                            "Measured ",
                            RelativeTime(h, {
                              key: "measured",
                              props: { at: latest.measuredAt, format: "phrase" },
                            }),
                          ),
                        ),
                      treeCount > 1 &&
                        h.button
                          .attrs({ type: "button" })
                          .class("min-h-11 text-sm font-medium text-accent-text lg:hidden")
                          .on("click", TreeMessage.ShowList())
                          .children("All folders (", String(treeCount), ")"),
                    ),
                  WorkingTreeDetail(h, {
                    id: "working-tree-detail",
                    details: model.phone
                      ? { open: model.details, toggle: TreeMessage.ToggledDetails() }
                      : null,
                    receivedAt: h.props.receivedAt,
                    repository,
                    machine,
                    tree,
                    checkout: tree.entry.checkout,
                    onShowWorkingTree: choose,
                    use,
                  }),
                ),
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
                clone.stashes.total > 0 &&
                StashesSection(h, {
                  key: clone.anchor.checkout.path,
                  props: {
                    repository,
                    machine,
                    checkout: clone.anchor.checkout,
                    git: { ...clone.anchor.git, stashes: clone.stashes },
                  },
                }),
            ),
          h.div
            .key("folders")
            .class("min-w-0 space-y-4 lg:col-start-1 lg:row-start-1")
            .children(
              h.div
                .ref(list)
                .attrs({ tabindex: "-1", "aria-label": "Folder list", role: "region" })
                .class("space-y-3 lg:max-h-[62dvh] lg:overflow-y-auto")
                .onMount(
                  revealCurrent({
                    current: selectedPath,
                    loaded: true,
                    listed: true,
                    searching: false,
                  }),
                )
                .children(
                  clones.map((item) =>
                    h.div.key(item.path).children(
                      WorkingTreeOutline(h, {
                        machine,
                        clone: item,
                        sizes,
                        title: clones.length > 1 ? `Clone in ${folderName(item.path)}` : "Folders",
                        selectedPath,
                        groupOverrides: (kind) =>
                          model.groups.find(
                            (group) => group.clone === item.path && group.kind === kind,
                          )?.open,
                        onToggleGroup: (kind, open) =>
                          TreeMessage.ToggledGroup({ clone: item.path, kind, open }),
                        onChoosePath: choose,
                        onCleanUp:
                          cleanUp(finished.filter((worktree) => worktree.mainPath === item.path))
                            ?.onPress ?? null,
                        onRemove: mayRemove
                          ? (target) =>
                              TreeMessage.OpenedDialog({ dialog: { _tag: "Remove", ...target } })
                          : null,
                      }),
                    ),
                  ),
                ),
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
            ),
          opened,
        );
    },
  })
  .pipe(Component.provide([StartBatch.layer, LiveDiskUse.layer]));
