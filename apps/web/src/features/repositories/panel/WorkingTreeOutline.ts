import { ChevronDown, ChevronRight, FolderGit2, GitFork } from "lucide";

import { Chip } from "#/ui/Chip.ts";
import { folderName } from "#/ui/folderName.ts";
import { Icon } from "#/ui/Icon.ts";
import { plural } from "#/ui/plural.ts";
import { commitsToSync } from "@fleetfrog/protocol/domain/checkoutSummary";
import { workingTreesOf } from "@fleetfrog/protocol/domain/workingTrees";

import { machineBlocker } from "../../actions/actionAvailability.ts";
import { SyncGlyphs } from "../../branches/BranchState.ts";
import { Glyph } from "../CellContent.ts";
import { CountPill, ListCard, ListSection } from "./ListSection.ts";
import { WorkingTreeDetail } from "./WorkingTreeDetail.ts";

import type { DateTime } from "effect";
import type { Html } from "effect/ui/html";

import type { Machine, Repository } from "@fleetfrog/protocol/domain/fleet";
import type { CloneOutline, WorkingTree } from "@fleetfrog/protocol/domain/workingTrees";

const presenceWords = {
  Present: null,
  Missing: "Folder gone",
  Broken: "Link broken",
} satisfies Record<WorkingTree["presence"], string | null>;

function problemChip(problem: NonNullable<WorkingTree["problem"]>) {
  switch (problem._tag) {
    case "Unreadable":
      return "Unreadable";
    case "Conflicts":
      return "Conflicts";
    case "Operation":
      return `${problem.operation} in progress`;

    default: {
      const _exhaustive: never = problem;

      return _exhaustive;
    }
  }
}

function StatusChips<M>(h: Html.H<M>, { tree }: { readonly tree: WorkingTree }) {
  const presence = tree.entry?.checkout.unavailable
    ? "Drive unavailable"
    : presenceWords[tree.presence];

  const { git, merge, problem } = tree;
  const upstream = git?.head._tag === "Branch" ? git.head.upstream : null;
  const changes = git === null ? 0 : git.changed.total + git.untracked.total;

  return h.span
    .class("flex flex-wrap items-center gap-1.5 text-xs font-medium tabular-nums")
    .children(
      presence !== null && Chip(h, "changes").children(presence),
      problem !== null && Chip(h, "danger").children(problemChip(problem)),
      changes > 0 &&
        Glyph(h, {
          className: "text-changes",
          symbol: `●${changes}`,
          meaning: plural(changes, "changed file"),
        }),
      git !== null && SyncGlyphs(h, commitsToSync(git.head)),
      merge !== null &&
        Chip(h, "clean").children(
          merge._tag === "PullRequest" ? `Merged #${merge.pullRequest.number}` : "Merged",
        ),
      merge === null && upstream?.gone === true && Chip(h, "changes").children("Remote deleted"),
      git?.head._tag === "Branch" &&
        upstream === null &&
        merge === null &&
        Chip(h, "neutral").children("No upstream"),
    );
}

function TreeLabel<M>(h: Html.H<M>, { tree }: { readonly tree: WorkingTree }) {
  if (tree.entry?.checkout.status._tag === "Failed") {
    return h.span.class("min-w-0 wrap-anywhere").children(folderName(tree.path));
  }

  return h.span
    .class("min-w-0 wrap-anywhere font-mono text-[0.8125rem]")
    .children(tree.branch ?? "Detached HEAD");
}

function TreeRow<M>(
  h: Html.H<M>,
  {
    repository,
    machine,
    receivedAt,
    clonePath,
    tree,
    expanded,
    onToggle,
    onRemove,
    onChoosePath,
  }: {
    readonly repository: Repository;
    readonly machine: Machine;
    readonly receivedAt: DateTime.Utc;
    readonly clonePath: string;
    readonly tree: WorkingTree;
    readonly expanded: boolean;
    readonly onToggle: M;
    readonly onRemove:
      | ((target: { readonly mainPath: string; readonly worktree: string }) => M)
      | null;
    readonly onChoosePath: (path: string) => M;
  },
) {
  const icon = tree.kind === "Main" ? FolderGit2 : GitFork;
  const detailId = "working-tree-detail";

  const content = [
    Icon(h, icon, "mt-0.5 shrink-0 self-start text-ink-muted"),
    h.span
      .class("min-w-28 flex-1")
      .children(
        h.span
          .class("flex min-w-0 items-center gap-2 font-medium")
          .children(TreeLabel(h, { tree })),
        h.span
          .class("mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-ink-muted")
          .children(h.span.class("min-w-0 wrap-anywhere").children(folderName(tree.path))),
      ),
    StatusChips(h, { tree }),
  ];

  if (tree.entry === null) {
    return h.li
      .key(tree.path)
      .class("flex items-center gap-2.5 rounded-lg px-2 py-1.5 text-sm flex-wrap")
      .attr("title", tree.path)
      .children(
        content,
        onRemove !== null &&
          machineBlocker(machine, "RemoveWorktree") === null &&
          h.button
            .attr("type", "button")
            .on("click", onRemove({ mainPath: clonePath, worktree: tree.path }))
            .attr("aria-label", `Remove the worktree at ${tree.path}`)
            .class(
              "shrink-0 rounded px-1.5 py-0.5 text-xs text-ink-muted hover:bg-fill hover:text-danger",
            )
            .children("Remove"),
      );
  }

  return h.li
    .key(tree.path)
    .class(expanded ? "overflow-hidden rounded-lg bg-fill" : "")
    .children(
      h.button
        .attr("type", "button")
        .attr("aria-expanded", expanded ? "true" : "false")
        .attr("aria-controls", expanded ? detailId : undefined)
        .on("click", onToggle)
        .attr("title", tree.path)
        .class(
          "flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-start text-sm flex-wrap hover:bg-fill",
        )
        .children(
          content,
          Icon(
            h,
            ChevronDown,
            `size-4 shrink-0 text-ink-muted transition-transform motion-reduce:transition-none ${expanded ? "rotate-180" : ""}`,
          ),
        ),
      expanded &&
        WorkingTreeDetail(h, {
          id: detailId,
          repository,
          machine,
          receivedAt,
          tree,
          checkout: tree.entry.checkout,
          onShowWorkingTree: onChoosePath,
        }),
    );
}

type GroupKind = "Finished" | "RemoteGone";

const groupWords = {
  Finished: { title: "Finished", note: "Merged and clean" },
  RemoteGone: { title: "Remote deleted", note: "No merge found" },
} satisfies Record<GroupKind, { readonly title: string; readonly note: string }>;

export function WorkingTreeOutline<M>(
  h: Html.H<M>,
  {
    repository,
    machine,
    receivedAt,
    clone,
    title,
    selectedPath,
    expandedPath,
    groupOverrides,
    onTogglePath,
    onRemove,
    onToggleGroup,
    onChoosePath,
    onCleanUp,
  }: {
    readonly repository: Repository;
    readonly machine: Machine;
    readonly receivedAt: DateTime.Utc;
    readonly clone: CloneOutline;
    readonly title: string | null;
    readonly selectedPath: string;
    readonly expandedPath: string | null;
    readonly groupOverrides: (kind: GroupKind) => boolean | undefined;
    readonly onTogglePath: (path: string) => M;
    readonly onToggleGroup: (kind: GroupKind, open: boolean) => M;
    readonly onChoosePath: (path: string) => M;
    readonly onCleanUp: M | null;
    readonly onRemove:
      | ((target: { readonly mainPath: string; readonly worktree: string }) => M)
      | null;
  },
) {
  const active = clone.linked.filter(({ lifecycle }) => lifecycle._tag === "Active");

  const groups = (["Finished", "RemoteGone"] as const).map((kind) => ({
    kind,
    trees: clone.linked.filter(({ lifecycle }) => lifecycle._tag === kind),
  }));

  const row = (tree: WorkingTree) =>
    TreeRow(h, {
      repository,
      machine,
      receivedAt,
      clonePath: clone.path,
      tree,
      expanded: tree.path === expandedPath,
      onRemove,
      onToggle: onTogglePath(tree.path),
      onChoosePath,
    });

  const outline = h.ul.children(
    clone.main === null
      ? h.li
          .class("flex items-center gap-2.5 rounded-lg px-2 py-1.5 text-sm")
          .attr("title", clone.path)
          .children(
            Icon(h, FolderGit2, "shrink-0 text-ink-muted"),
            h.span.class("min-w-0 flex-1 truncate").children(folderName(clone.path)),
            h.span.class("shrink-0 text-xs text-ink-muted").children("Clone not scanned"),
          )
      : row(clone.main),
    clone.linked.length > 0 &&
      h.li.children(
        h.ul.class("ms-4 border-s border-line ps-1.5").children(
          active.map(row),
          groups.map(({ kind, trees }) => {
            if (trees.length === 0) {
              return null;
            }

            const open = groupOverrides(kind) ?? trees.some(({ path }) => path === selectedPath);

            return h.li.key(kind).children(
              h.div.class("flex items-center gap-2 pe-1 max-xs:flex-wrap").children(
                h.button
                  .attr("type", "button")
                  .attr("aria-expanded", open ? "true" : "false")
                  .on("click", onToggleGroup(kind, !open))
                  .class(
                    "flex min-h-8 min-w-0 flex-1 items-center gap-2 rounded-lg px-2 text-start text-sm max-xs:basis-full max-xs:flex-wrap hover:bg-fill",
                  )
                  .children(
                    Icon(
                      h,
                      ChevronRight,
                      `shrink-0 text-ink-muted transition-transform motion-reduce:transition-none ${open ? "rotate-90" : ""}`,
                    ),
                    h.span
                      .class("min-w-0 font-medium whitespace-nowrap max-xs:whitespace-normal")
                      .children(groupWords[kind].title),
                    CountPill(h, { count: trees.length }),
                    h.span
                      .class("truncate text-xs text-ink-muted max-xs:basis-full")
                      .children(groupWords[kind].note),
                  ),
                kind === "Finished" &&
                  onCleanUp !== null &&
                  h.button
                    .attr("type", "button")
                    .on("click", onCleanUp)
                    .class(
                      "shrink-0 rounded px-1.5 py-0.5 text-xs font-medium text-accent-text pointer-coarse:min-h-9 hover:bg-fill",
                    )
                    .children("Clean up…"),
              ),
              open && h.ul.children(trees.map(row)),
            );
          }),
        ),
      ),
  );

  return title === null
    ? ListCard(h, { children: [outline] })
    : ListSection(h, { title, count: workingTreesOf(clone).length, children: [outline] });
}
