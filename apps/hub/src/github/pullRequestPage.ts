import { localWorkPageSize } from "@fleetfrog/protocol/dashboard/localWork";
import { clonePath } from "@fleetfrog/protocol/domain/checkout";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import {
  githubPullPath,
  openPullRequests,
  pullRequestGroups,
  type PullMatches,
} from "@fleetfrog/protocol/domain/github";

import { demoPullRequest, demoLimitedRepository } from "../demo/demoPullRequest.ts";
import { readingsFrom } from "./githubReadings.ts";

import type { DateTime } from "effect";

import type {
  PullRequestCopy,
  PullRequestPage,
  PullRequestQuery,
  PullRequestRow,
} from "@fleetfrog/protocol/dashboard/pullRequests";
import type { LinkedWorktree, PullRequest } from "@fleetfrog/protocol/domain/checkout";
import type { Fleet, MachineCheckout, Repository } from "@fleetfrog/protocol/domain/fleet";

import type { GithubViewer } from "../auth/userStore.ts";
import type { Readings } from "./githubReadings.ts";
import type { GithubSettings } from "./githubStore.ts";

function unscannedWorktree(
  repository: Repository,
  machineId: string,
  worktrees: ReadonlyArray<LinkedWorktree>,
  branch: string,
) {
  for (const tree of worktrees) {
    if (tree.branch !== branch) {
      continue;
    }

    const scan = repository.checkouts.find(
      (entry) => entry.machineId === machineId && entry.checkout.path === tree.path,
    )?.checkout;

    if (scan?.unavailable || (tree.state === "Present" && scan?.status._tag !== "Read")) {
      return { path: tree.path, lastReading: scan?.unavailable ? scan : undefined };
    }
  }

  return undefined;
}

function cloneKey({ machineId, checkout }: MachineCheckout) {
  return JSON.stringify([machineId, clonePath(checkout)]);
}

function branchCopies(
  repository: Repository,
  machines: Map<string, Fleet["machines"][number]>,
  branch: string,
  sha: string | undefined,
  reportedPull: PullRequest | undefined,
  matchesPath: PullMatches,
) {
  const copies: PullRequestCopy[] = [];
  const reported = new Map<string, PullRequestCopy>();
  const active = new Set<string>();

  const reportingClones =
    reportedPull &&
    new Set(
      repository.checkouts.flatMap((entry) =>
        entry.checkout.github?.pullRequests.some(
          (pull) =>
            pull.number === reportedPull.number && pull.branch === branch && matchesPath(pull),
        )
          ? [cloneKey(entry)]
          : [],
      ),
    );

  for (const copyEntry of repository.checkouts) {
    const { machineId, checkout } = copyEntry;
    const machine = machines.get(machineId);
    const clone = cloneKey(copyEntry);

    if (
      !machine ||
      checkout.status._tag !== "Read" ||
      (reportingClones && !reportingClones.has(clone))
    ) {
      continue;
    }

    const { git } = checkout.status;
    const current = git.head._tag === "Branch" && git.head.name === branch;
    const local = git.branches.items.find((item) => item.name === branch);

    const linked =
      !current && checkout.worktree._tag === "Main"
        ? unscannedWorktree(repository, machineId, git.worktrees, branch)
        : undefined;

    if (!current && !local && !linked) {
      continue;
    }

    const locationUnknown =
      !current &&
      !linked &&
      repository.checkouts.some(
        (entry) =>
          entry.machineId === machineId &&
          entry.checkout.unavailable &&
          entry.checkout.status._tag === "Failed" &&
          entry.checkout.worktree._tag === "Linked" &&
          entry.checkout.worktree.mainPath === clonePath(checkout) &&
          !git.worktrees.some((tree) => tree.path === entry.checkout.path),
      );

    const { unavailable, scannedAt } = linked?.lastReading ?? checkout;
    const commit = current ? git.lastCommit?.sha : local?.tip?.sha;

    const copy = {
      repository: repository.key,
      machine: machineId,
      name: machineLabel(machine),
      path: linked?.path ?? checkout.path,
      awaitingScan: Boolean(linked && !linked.lastReading),
      online: machine.connection._tag === "Online",
      scannedAt,
      branchVerified: sha !== undefined,
      ...(unavailable && { unavailable }),
      matches: !unavailable && !locationUnknown && sha && commit ? sha === commit : null,
      parked: locationUnknown ? null : !current && !linked,
    };

    if (current) {
      copies.push(copy);
      active.add(clone);
    } else if (!reported.has(clone) || checkout.worktree._tag === "Main") {
      reported.set(clone, copy);
    }
  }

  for (const [clone, copy] of reported) {
    if (!active.has(clone)) {
      copies.push(copy);
    }
  }

  return copies;
}

export function pullRequestPage(
  fleet: Fleet,
  input: PullRequestQuery,
  viewer: GithubViewer | null,
  settings: GithubSettings | null,
  latest: Readings,
  now: DateTime.Utc,
  { demo, allowed }: { readonly demo: boolean; readonly allowed?: ReadonlySet<string> | undefined },
): PullRequestPage {
  const connections = settings?.connections ?? [];
  const connected = demo || connections.length > 0;
  const { repositories, rejected, accounts, tokenExpiries } = readingsFrom(settings, latest);

  const expired = new Set(
    tokenExpiries
      .filter(({ expiresAt }) => expiresAt && expiresAt.epochMilliseconds <= now.epochMilliseconds)
      .map(({ token }) => token),
  );

  const working = connections.filter(
    (connection) => !rejected.includes(connection) && !expired.has(connection.token),
  );

  const owners = new Set(
    working.map(({ token, verified }) => verified?.id ?? accounts?.get(token)?.id),
  );

  const [candidate] = owners;

  const automatic =
    viewer?.sole &&
    owners.size === 1 &&
    candidate &&
    !connections.some(
      ({ verified }) => verified?.id === candidate && verified.user !== viewer.user,
    );

  const account = viewer?.id ?? (automatic ? candidate : undefined);

  const id = demo ? "visitor" : account;
  const identified = demo || (connected && Boolean(id));
  const selected = input.repositories && new Set(input.repositories);

  const machines = new Map<string, Fleet["machines"][number]>(
    fleet.machines.map((machine) => [machine.id, machine]),
  );

  let unavailable = 0;

  const visible = fleet.repositories.filter((repo) => {
    if (allowed && !allowed.has(repo.key)) {
      return false;
    }

    if (
      repositories.get(repo.key)?.transferred ||
      repo.checkouts.some(({ checkout }) => checkout.githubTransferred)
    ) {
      if (!selected || selected.has(repo.key)) {
        unavailable++;
      }

      return false;
    }

    return true;
  });

  const byPath = pullRequestGroups(visible, { readings: repositories, useUnmatched: !connected });

  const ignored = new Set<string>(settings?.ignored);
  const query = input.query.trim().toLowerCase();

  const sections: Record<PullRequestRow["section"], PullRequestRow[]> = {
    review: [],
    opened: [],
    other: [],
  };

  let latestReadAt: DateTime.Utc | null = null;

  function includeReading(at: DateTime.Utc | null) {
    if (at && (!latestReadAt || at.epochMilliseconds > latestReadAt.epochMilliseconds)) {
      latestReadAt = at;
    }
  }

  let partial = 0,
    stale = 0;

  for (const [path, group] of byPath) {
    const repo = group.repos.find((member) => !selected || selected.has(member.key));

    if (!repo) {
      continue;
    }

    const { hub } = group;
    const reading = repositories.get(hub?.key ?? repo.key);
    const details = reading?.details;

    const personalExtras =
      id && details
        ? details.restricted.filter(({ number }) => {
            const detail = details.byNumber.get(number);

            return detail?.authorId === id || detail?.reviewers.includes(id);
          })
        : [];

    const summary = openPullRequests(
      hub && personalExtras.length
        ? { ...hub, pullRequests: [...hub.pullRequests, ...personalExtras] }
        : (hub ?? undefined),
      group.checkouts,
      group.matches,
      connected ? undefined : input.machine,
    );

    if (!demo && !reading?.readable && !ignored.has(path.split("/")[0] ?? "")) {
      unavailable++;
    }

    includeReading(summary.checkedAt);

    if (hub?.onlyOwn || reading?.details?.partial || (demo && path === demoLimitedRepository)) {
      partial++;
    }

    const old = (at: DateTime.Utc) =>
      now.epochMilliseconds - at.epochMilliseconds >
      Math.max(300, fleet.polling.githubSeconds * 2) * 1000;

    if (
      (summary.checkedAt && old(summary.checkedAt)) ||
      summary.pullRequests.some(({ readAt }) => old(readAt))
    ) {
      stale++;
    }

    for (const { pull: pr, readAt } of summary.pullRequests) {
      const url = `https://github.com/${path}/pull/${pr.number}`;

      const detail = demo ? demoPullRequest(path, pr) : details?.byNumber.get(pr.number);

      const section =
        id && detail?.reviewers.includes(id)
          ? "review"
          : id && detail?.authorId === id
            ? "opened"
            : "other";

      const heads =
        !detail ||
        (detail.path && (group.aliases.has(detail.path) || detail.path === githubPullPath(pr)))
          ? group
          : detail.path && byPath.get(detail.path);

      const copies = heads
        ? heads.repos.flatMap((item) =>
            branchCopies(
              item,
              machines,
              detail?.branch ?? pr.branch,
              detail?.sha,
              detail ? undefined : pr,
              group.matches,
            ),
          )
        : [];

      if (
        input.machine &&
        !copies.some((copy) => copy.machine === input.machine) &&
        (copies.length || (identified && section !== "review"))
      ) {
        continue;
      }

      const author = detail?.author ?? null;

      if (
        query &&
        ![
          path,
          ...group.aliases,
          ...group.repos.map((member) => member.label),
          pr.title,
          `#${pr.number}`,
          pr.branch,
          author,
          ...copies.map((copy) => copy.name),
        ].some((text) => text?.toLowerCase().includes(query))
      ) {
        continue;
      }

      const at = detail && hub ? hub.readAt : readAt;
      includeReading(at);
      sections[section].push({
        ...pr,
        url,
        repository: repo.key,
        label: path,
        section,
        author,
        checks: detail?.checks ?? null,
        readAt: at,
        stale: old(at),
        copies,
      });
    }
  }

  const personal = sections.review.length + sections.opened.length;
  const start = input.page * localWorkPageSize;

  const rows = [
    ...sections.review,
    ...sections.opened,
    ...(input.filter === "all" || !identified ? sections.other : []),
  ];

  return {
    rows: rows.slice(start, start + localWorkPageSize),
    total: personal + sections.other.length,
    personal,
    identified,
    latestReadAt,

    connected,
    limited: latest.nearLimit || latest.failure?.reason === "RateLimited",
    unavailable,
    partial,
    stale,
    failed: latest.failure?.reason === "Unavailable" || rejected.length > 0,
  };
}
