import { CloudOff, GitMerge, TriangleAlert } from "lucide";

import { Button } from "#/ui/Button.ts";
import { folderName } from "#/ui/folderName.ts";
import { Icon } from "#/ui/Icon.ts";
import { plural } from "#/ui/plural.ts";

import { pullSkipReason } from "../../actions/actionAvailability.ts";
import { activeRunFor } from "../../actions/runLookup.ts";
import { workingTreesOf } from "../workingTrees.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { RunsSnapshot } from "@fleetfrog/protocol/domain/activity";
import type { Machine } from "@fleetfrog/protocol/domain/fleet";

import type { CloneOutline, WorkingTree, WorkingTreeProblem } from "../workingTrees.ts";

function problemText(problem: WorkingTreeProblem) {
  switch (problem._tag) {
    case "Unreadable":
      return "couldn't be read";
    case "Conflicts":
      return "has merge conflicts";
    case "Operation":
      return `has a ${problem.operation} in progress`;

    default: {
      const _exhaustive: never = problem;

      return _exhaustive;
    }
  }
}

const suggestionTones = {
  plain: "",
  danger: "text-danger",
  changes: "text-changes",
} as const;

function Suggestion<M>(
  h: Html.H<M>,
  {
    key,
    icon,
    tone = "plain",
    children,
    action,
  }: {
    readonly key: string;
    readonly icon: View.Input<M>;
    readonly tone?: keyof typeof suggestionTones;
    readonly children: View.Input<M>;
    readonly action: View.Input<M>;
  },
) {
  return h.li
    .key(key)
    .class(`flex items-center gap-2.5 px-3 py-2 text-sm ${suggestionTones[tone]}`)
    .children(
      h.span.attr("aria-hidden", "true").class("flex shrink-0").children(icon),
      h.span.class("min-w-0 flex-1").children(children),
      action,
    );
}

function treeName<M>(h: Html.H<M>, tree: WorkingTree) {
  return tree.branch === null
    ? folderName(tree.path)
    : h.span.class("font-mono text-[13px] font-medium").children(tree.branch);
}

export function SuggestedActions<M>(
  h: Html.H<M>,
  {
    machine,
    clones,
    onChoosePath,
    cleanUp,
    runs,
    pending,
    failure,
    onPull,
  }: {
    readonly machine: Machine;
    readonly clones: ReadonlyArray<CloneOutline>;
    readonly onChoosePath: (path: string) => M;
    readonly cleanUp: { readonly count: number; readonly onPress: M } | null;
    readonly runs: RunsSnapshot;
    readonly pending: boolean;
    readonly failure: string | null;
    readonly onPull: (path: string) => M;
  },
) {
  const trees = clones.flatMap(workingTreesOf);

  const remoteGone = trees.filter(
    ({ git, merge }) =>
      merge === null && git?.head._tag === "Branch" && git.head.upstream?.gone === true,
  );

  const problems = trees.flatMap((tree) =>
    tree.problem === null ? [] : [{ tree, problem: tree.problem }],
  );

  const behind = trees.flatMap((tree) => {
    const checkout = tree.entry?.checkout;
    const upstream = tree.git?.head._tag === "Branch" ? tree.git.head.upstream : null;

    return checkout === undefined ||
      upstream === null ||
      upstream.gone ||
      upstream.behind === 0 ||
      pullSkipReason(machine, checkout) !== null
      ? []
      : [{ tree, checkout, behind: upstream.behind }];
  });

  if (
    problems.length + behind.length + remoteGone.length === 0 &&
    cleanUp === null &&
    failure === null
  ) {
    return null;
  }

  return h.section
    .attr("aria-label", "Suggested actions")
    .class("overflow-hidden rounded-xl border border-line bg-surface")
    .children(
      h.ul.class("divide-y divide-line").children(
        problems.map(({ tree, problem }) =>
          Suggestion(h, {
            key: "problem:" + tree.path,
            icon: Icon(h, TriangleAlert, ""),
            tone: "danger",
            action: Button(h, {
              tone: "quiet",
              size: "compact",
              onPress: onChoosePath(tree.path),
            }).children("Show"),
            children: [treeName(h, tree), " ", problemText(problem)],
          }),
        ),
        behind.map(({ tree, checkout, behind: commits }) =>
          Suggestion(h, {
            key: "behind:" + tree.path,
            icon: h.span
              .class("text-xs font-semibold text-sync tabular-nums")
              .children("↓", String(commits)),
            action: Button(h, {
              size: "compact",
              disabled:
                pending || activeRunFor(runs, { machineId: machine.id, checkout }) !== undefined,
              onPress: onPull(checkout.path),
            }).children("Pull"),
            children: [treeName(h, tree), " is ", plural(commits, "commit"), " behind"],
          }),
        ),
        remoteGone.map((tree) =>
          Suggestion(h, {
            key: "gone:" + tree.path,
            icon: Icon(h, CloudOff, ""),
            tone: "changes",
            action: Button(h, {
              tone: "quiet",
              size: "compact",
              onPress: onChoosePath(tree.path),
            }).children("Show"),
            children: [treeName(h, tree), "'s remote branch was deleted, and no merge was found"],
          }),
        ),
        cleanUp !== null &&
          Suggestion(h, {
            key: "cleanup",
            icon: Icon(h, GitMerge, "text-clean"),
            action: Button(h, { size: "compact", onPress: cleanUp.onPress }).children("Clean up…"),
            children: [plural(cleanUp.count, "worktree"), " merged and clean"],
          }),
      ),
      failure !== null &&
        h.p
          .attr("role", "status")
          .class("border-t border-line px-3 py-2 text-sm text-danger")
          .children(failure),
    );
}
