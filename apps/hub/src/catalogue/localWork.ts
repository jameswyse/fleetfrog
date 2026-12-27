import { localWorkPageSize } from "@fleetfrog/protocol/dashboard/localWork";
import { branchStanding } from "@fleetfrog/protocol/domain/branchStanding";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import {
  outlineCell,
  parkedBranches,
  workingTreesOf,
} from "@fleetfrog/protocol/domain/workingTrees";

import type { DateTime } from "effect";

import type {
  LocalWorkPage,
  LocalWorkQuery,
  LocalWorkRow,
} from "@fleetfrog/protocol/dashboard/localWork";
import type { Checkout, LocalBranch, Upstream } from "@fleetfrog/protocol/domain/checkout";
import type { Fleet, Machine } from "@fleetfrog/protocol/domain/fleet";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";
import type { Role } from "@fleetfrog/protocol/domain/user";

function divergence(
  checkout: Checkout,
  upstream: Upstream | null,
  branch: LocalBranch | undefined,
) {
  if (upstream && !upstream.gone) {
    return { ahead: upstream.ahead, upstream: null };
  }

  const standing =
    branch?.tip &&
    branchStanding(
      { name: branch.name, tip: branch.tip },
      checkout.github?.mergedPullRequests ?? [],
    );

  if (standing?._tag === "MergedPullRequest" || (upstream?.gone && standing?._tag === "Merged")) {
    return { ahead: 0, upstream: null };
  }

  return {
    ahead: standing?._tag === "LocalOnly" ? standing.commits : 0,
    upstream: upstream?.gone ? "gone" : "none",
  } as const;
}

function scanWarning(machine: Machine, partial: boolean, fleet: Fleet, now: DateTime.Utc) {
  if (machine.connection._tag === "Offline") {
    return "offline";
  }

  if (!machine.lastDiscoveryAt || !machine.lastStatusAt) {
    return "unread";
  }

  if (partial || machine.discoveryRoots.some(({ status }) => status !== "Folder")) {
    return "partial";
  }

  const { idleStatusSeconds, discoverySeconds } = fleet.polling;

  if (
    now.epochMilliseconds - machine.lastStatusAt.epochMilliseconds >
      Math.max(90, idleStatusSeconds * 2) * 1000 ||
    now.epochMilliseconds - machine.lastDiscoveryAt.epochMilliseconds > discoverySeconds * 2000
  ) {
    return "stale";
  }

  return null;
}

export function localWork(
  fleet: Fleet,
  input: LocalWorkQuery,
  now: DateTime.Utc,
  role: Role,
): LocalWorkPage {
  const partial = new Set<MachineId>();

  const machines = fleet.machines.filter(
    (machine) => machine.features.repositories && (!input.machine || machine.id === input.machine),
  );

  const names = new Map(machines.map((machine) => [machine.id, machineLabel(machine)]));
  const selected = input.repositories && new Set(input.repositories);
  const query = input.query.trim().toLowerCase();
  const counts = { all: 0, changes: 0, push: 0, untracked: 0, stashes: 0, cleanup: 0 };
  const matches: Array<{ row: LocalWorkRow; time: number }> = [];

  const duplicates = new Set<LocalWorkRow>();

  function collect(row: LocalWorkRow, time: number) {
    if (
      query &&
      ![row.label, row.repository, row.branch, row.path, names.get(row.machine)].some((value) =>
        value?.toLowerCase().includes(query),
      )
    ) {
      return;
    }

    const cleanup = row.kind === "cleanup";

    if (cleanup) {
      counts.cleanup++;
    } else {
      counts.all++;
    }

    if (row.changes) {
      counts.changes++;
    }

    if (row.ahead) {
      counts.push++;
    }

    if (row.upstream) {
      counts.untracked++;
    }

    if (row.stashes) {
      counts.stashes++;
    }

    const { filter } = input;

    if (
      cleanup !== (filter === "cleanup") ||
      (filter === "changes" && !row.changes) ||
      (filter === "push" && !row.ahead) ||
      (filter === "untracked" && !row.upstream) ||
      (filter === "stashes" && !row.stashes)
    ) {
      return;
    }

    const edited = row.workedAt?.epochMilliseconds ?? time;
    const latest = row.ahead && filter !== "changes" ? Math.max(time, edited) : edited;
    matches.push({ row, time: filter === "push" ? time : latest });
  }

  for (const { key, label, checkouts } of fleet.repositories) {
    if (selected && !selected.has(key)) {
      continue;
    }

    for (const [machine, entries] of Map.groupBy(checkouts, (entry) => entry.machineId)) {
      if (!names.has(machine)) {
        continue;
      }

      const unavailable = new Map(
        entries.flatMap(({ checkout }) =>
          checkout.unavailable ? [[checkout.path, checkout.scannedAt] as const] : [],
        ),
      );

      if (unavailable.size) {
        partial.add(machine);
      }

      const firstByBranch = new Map<string | null, LocalWorkRow>();

      const add = (work: LocalWorkRow, time: number) => {
        const at = unavailable.get(work.path);
        const row = at ? { ...work, unavailableSinceRead: at } : work;

        if (
          entries.length > 1 &&
          (row.branch !== null || row.kind === "stashes") &&
          (row.kind === "cleanup") === (input.filter === "cleanup")
        ) {
          const first = firstByBranch.get(row.branch);

          if (first) {
            duplicates.add(first);
            duplicates.add(row);
          } else {
            firstByBranch.set(row.branch, row);
          }
        }

        collect(row, time);
      };

      const base = {
        repository: key,
        label,
        machine,
        lastSession: null,
        changes: 0,
        stashes: 0,
        ahead: 0,
        upstream: null,
      };

      for (const clone of outlineCell({
        entries,
        ignoredBranches: fleet.cleanup.ignoredBranches,
      })) {
        if (clone.unreportedBranches > 0 || !clone.main) {
          partial.add(machine);
        }

        const trees = workingTreesOf(clone);
        let stashSource = clone.anchor;

        for (const tree of trees) {
          const { git, branch, entry, path } = tree;

          if (tree.presence === "Broken" || (tree.presence === "Present" && (!entry || !git))) {
            partial.add(machine);
          }

          if (!entry || !git) {
            continue;
          }

          const { checkout } = entry;

          if (
            (!checkout.unavailable || stashSource?.checkout.unavailable) &&
            (!stashSource ||
              checkout.scannedAt.epochMilliseconds >
                stashSource.checkout.scannedAt.epochMilliseconds)
          ) {
            stashSource = { checkout, git };
          }

          const { head, branches, lastCommit } = git;
          const time = lastCommit?.committedAt.epochMilliseconds ?? 0;

          if (tree.lifecycle._tag === "Finished") {
            if (role === "admin") {
              add({ ...base, kind: "cleanup", branch, path }, time);
            }

            continue;
          }

          const changes = git.changed.total + git.untracked.total;

          const sync =
            head._tag === "Branch"
              ? divergence(
                  checkout,
                  head.upstream,
                  branches.items.find(({ name }) => name === head.name),
                )
              : {
                  ahead: head._tag === "Detached" ? (head.unpushedCommits ?? 0) : 0,
                  upstream: null,
                };

          if (head._tag === "Detached" && head.unpushedCommits === undefined) {
            partial.add(machine);
          }

          if (changes || sync.ahead || sync.upstream) {
            add(
              {
                ...base,
                ...sync,
                kind: "checkout",
                branch,
                path,
                changes,
                ...(changes && git.lastEditedAt && { workedAt: git.lastEditedAt }),
              },
              time,
            );
          }
        }

        if (!clone.anchor) {
          continue;
        }

        const { checkout, git } = clone.anchor;
        const path = checkout.path;

        if (stashSource?.git.stashes.total) {
          const stashes = stashSource.git.stashes;
          let newest: DateTime.Utc | undefined;

          for (const { createdAt } of stashes.items) {
            if (createdAt && (!newest || createdAt.epochMilliseconds > newest.epochMilliseconds)) {
              newest = createdAt;
            }
          }

          add(
            {
              ...base,
              kind: "stashes",
              branch: null,
              path,
              stashes: stashes.total,
              ...(newest && { workedAt: newest }),
            },
            0,
          );
        }

        const remaining = trees.filter((tree) => tree.presence !== "Missing" || tree.git);

        const parked =
          remaining.length === trees.length
            ? clone.parked
            : parkedBranches(remaining, git.branches.items);

        for (const branch of parked) {
          const sync = divergence(checkout, branch.upstream, branch);

          if (sync.ahead || sync.upstream) {
            add(
              { ...base, ...sync, kind: "parked", branch: branch.name, path },
              branch.tip?.committedAt.epochMilliseconds ?? 0,
            );
          }
        }
      }
    }
  }

  matches.sort(
    (a, b) =>
      b.time - a.time ||
      a.row.label.localeCompare(b.row.label) ||
      a.row.machine.localeCompare(b.row.machine) ||
      a.row.path.localeCompare(b.row.path) ||
      (a.row.branch ?? "").localeCompare(b.row.branch ?? ""),
  );
  const start = input.page * localWorkPageSize;

  const warnings = machines.flatMap((machine) => {
    const reason = scanWarning(machine, partial.has(machine.id), fleet, now);

    return reason ? [{ machine: machine.id, reason, readAt: machine.lastStatusAt } as const] : [];
  });

  return {
    counts,
    warnings,
    rows: matches
      .slice(start, start + localWorkPageSize)
      .map(({ row }) => (duplicates.has(row) ? { ...row, duplicateBranch: true } : row)),
  };
}
