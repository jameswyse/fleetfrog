import { GitBranch, Trash2 } from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { recentFirst, tidyCandidates } from "@fleetfrog/protocol/domain/branchTidying";
import { parkedFastForwards } from "@fleetfrog/protocol/domain/pullEligibility";
import { branchesInOtherWorktrees } from "@fleetfrog/protocol/domain/switchEligibility";

import { machineBlocker } from "../../actions/actionAvailability.ts";
import { BranchState } from "../../branches/BranchState.ts";
import { ListSection, shortListInCard } from "./ListSection.ts";
import { ShortList } from "./ShortList.ts";

import type { Html } from "effect/ui/html";

import type { Machine, Repository } from "@fleetfrog/protocol/domain/fleet";
import type { CloneOutline } from "@fleetfrog/protocol/domain/workingTrees";

function branchTidying({
  repository,
  machine,
  clone,
  ignoredBranches,
}: {
  readonly ignoredBranches: ReadonlyArray<string>;
  readonly repository: Repository;
  readonly machine: Machine;
  readonly clone: CloneOutline;
}) {
  const { anchor } = clone;

  if (anchor === null || machineBlocker(machine, "DeleteBranches") !== null) {
    return null;
  }

  const tidying = tidyCandidates({
    checkout: anchor.checkout,
    git: anchor.git,
    inOtherWorktrees: branchesInOtherWorktrees({
      repository,
      machineId: machine.id,
      checkout: anchor.checkout,
    }),
    ignoredBranches,
  });

  return { ...anchor, candidates: tidying.candidates };
}

export function ParkedBranches<M>(
  h: Html.H<M>,
  {
    onTidy,
    onFastForward,
    repository,
    machine,
    clone,
    ignoredBranches,
  }: {
    readonly ignoredBranches: ReadonlyArray<string>;
    readonly repository: Repository;
    readonly machine: Machine;
    readonly clone: CloneOutline;
    readonly onFastForward:
      | ((path: string, branch: { name: string; commit: string; upstream: string }) => M)
      | null;
    readonly onTidy:
      | ((
          anchor: NonNullable<CloneOutline["anchor"]>,
          selection: { initiallyChosen?: ReadonlyArray<string> },
        ) => M)
      | null;
  },
) {
  const tidying =
    onTidy === null ? null : branchTidying({ repository, machine, clone, ignoredBranches });

  const main = clone.anchor;

  const fastForwards =
    onFastForward &&
    main?.checkout.worktree._tag === "Main" &&
    !main.checkout.unavailable &&
    machineBlocker(machine, "FastForward") === null
      ? new Map(
          parkedFastForwards(
            main.git,
            branchesInOtherWorktrees({
              repository,
              machineId: machine.id,
              checkout: main.checkout,
            }),
          ).map((branch) => [branch.name, onFastForward(main.checkout.path, branch)]),
        )
      : new Map<string, M>();

  const merged = clone.anchor?.checkout.github?.mergedPullRequests ?? [];
  const deletable = new Set(tidying?.candidates.map(({ name }) => name));

  if (clone.parked.length + clone.unreportedBranches === 0) {
    return null;
  }

  return ListSection(h, {
    title: "Other branches",
    count: clone.parked.length + clone.unreportedBranches,
    action:
      onTidy !== null &&
      tidying !== null &&
      tidying.candidates.length > 0 &&
      h.button
        .attr("type", "button")
        .on("click", onTidy(tidying, {}))
        .class(
          "rounded px-1.5 py-0.5 text-xs font-medium text-accent-text pointer-coarse:min-h-9 hover:bg-fill",
        )
        .children("Tidy branches…"),
    children: [
      (clone.main === null || clone.main.git === null) &&
        h.p
          .class("px-2 py-1.5 text-xs text-ink-muted")
          .children(
            "FleetFrog can't see which branch this clone's main checkout has, so one of these may be checked out there.",
          ),
      ShortList(h, {
        items: clone.parked.toSorted(recentFirst),
        total: clone.parked.length + clone.unreportedBranches,
        noun: "branch",
        pluralNoun: "branches",
        ...shortListInCard,
        render: (branch) => {
          const fastForward = fastForwards.get(branch.name);

          return h.li
            .key(branch.name)
            .class(
              "flex min-h-8 items-center gap-2.5 rounded-lg py-0.5 ps-2 pe-0.5 text-sm max-xs:flex-wrap hover:bg-fill",
            )
            .children(
              Icon(h, GitBranch, "shrink-0 text-ink-muted"),
              h.span
                .class("min-w-0 flex-1 wrap-anywhere font-mono text-[0.8125rem] max-xs:basis-2/3")
                .children(branch.name),
              BranchState(h, { branch, merged }),
              fastForward !== undefined &&
                h.button
                  .attr("type", "button")
                  .on("click", fastForward)
                  .class(
                    "rounded px-2 py-1 text-xs font-medium text-accent-text pointer-coarse:min-h-9 hover:bg-surface",
                  )
                  .children("Fast-forward…"),
              onTidy !== null && tidying !== null && deletable.has(branch.name)
                ? h.button
                    .attr("type", "button")
                    .on("click", onTidy(tidying, { initiallyChosen: [branch.name] }))
                    .attr("aria-label", `Delete ${branch.name}…`)
                    .attr("title", "Delete…")
                    .class(
                      "grid size-7 shrink-0 place-items-center rounded-md text-ink-muted pointer-coarse:size-9 hover:bg-surface hover:text-danger",
                    )
                    .children(Icon(h, Trash2, "size-3.5"))
                : h.span.attr("aria-hidden", "true").class("size-7 shrink-0 pointer-coarse:size-9"),
            );
        },
        key: "branches:" + clone.path,
      }),
    ],
  });
}
