import { Predicate } from "effect";

import { clonePath } from "@fleetfrog/protocol/domain/checkout";
import { homeRelative } from "@fleetfrog/protocol/domain/cloneDestination";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";

import { branchProblem, checkoutPage, location } from "../client/gitActions.ts";
import { showUnseen } from "./untrustedText.ts";

import type { ApprovalFindings } from "@fleetfrog/protocol/dashboard/approvals";
import type { GitStatus } from "@fleetfrog/protocol/domain/checkout";

import type { GitFleet } from "../catalogue/fleetFeed.ts";
import type { DiscardInput } from "../client/gitActions.ts";

function unpushedCommits({ head, branches }: GitStatus) {
  if (head._tag === "Detached") {
    return head.unpushedCommits ?? 0;
  }

  if (head._tag === "Branch" && head.upstream && !head.upstream.gone) {
    return head.upstream.ahead;
  }

  const tip = branches.items.find(({ name }) => name === head.name)?.tip;

  return tip && !tip.pushed && !tip.merged ? tip.localCommits : 0;
}

const problemWith = ({ blocked }: { readonly blocked: unknown }) =>
  Predicate.isString(blocked) ? blocked : "Check this repo's Git status on the machine first.";

export function findDiscard(fleet: GitFleet, { target, machineId, path, branch }: DiscardInput) {
  const copy = checkoutPage(fleet, "Discard", target).copies.get(location(machineId, path));

  if (!copy || copy.checkout.status._tag !== "Read") {
    return {
      label: copy?.label,
      machine: copy && machineLabel(copy.machine),
      names: [],
      facts: null,
      problem: copy ? problemWith(copy.current) : "FleetFrog can't find this folder any more.",
      describe: () => null,
    };
  }

  const { machine, checkout, current, label } = copy;
  const { git } = copy.checkout.status;
  const untracked = branch === undefined ? git.untracked.items : [];
  const names = [...git.changed.items.map((file) => file.path), ...untracked];

  const shown = {
    machineId,
    machine: machineLabel(machine),
    repositoryKey: current.repositoryKey,
    path: homeRelative(path, machine.info.homeDirectory) ?? path,
    branch: git.head._tag === "Detached" ? null : git.head.name,
    switchTo: branch ?? null,
    untrackedKept: git.untracked.total - untracked.length,
    unpushedCommits: unpushedCommits(git),
  };

  const describe = (seen: ReadonlySet<string>): ApprovalFindings => ({
    _tag: "Discard",
    ...shown,
    path: showUnseen(shown.path),
    files: [
      ...git.changed.items.map((file) => ({ path: file.path, kind: "Changed" as const })),
      ...untracked.map((name) => ({
        path: name,
        kind: name.endsWith("/") ? ("UntrackedFolder" as const) : ("Untracked" as const),
      })),
    ]
      .map((file) => ({ ...file, path: showUnseen(file.path), isNew: !seen.has(file.path) }))
      .toSorted((a, b) => Number(b.isNew) - Number(a.isNew)),
  });

  return {
    label,
    machine: shown.machine,
    names,
    facts: [
      shown,
      git.lastCommit?.sha,
      git.changed.items,
      git.untracked.items,
      machine.pairedAt,
      clonePath(checkout),
      checkout.originUrl,
    ],
    problem:
      current.blocked === null ? branchProblem("Discard", current, branch) : problemWith(current),
    describe,
  };
}
