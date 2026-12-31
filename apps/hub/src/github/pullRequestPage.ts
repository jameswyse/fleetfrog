import { Predicate, Schema } from "effect";

import { localWorkPageSize } from "@fleetfrog/protocol/dashboard/localWork";
import { clonePath } from "@fleetfrog/protocol/domain/checkout";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import {
  GithubPath,
  githubPullPath,
  openPullRequests,
  pullRequestGroups,
  type PullMatches,
} from "@fleetfrog/protocol/domain/github";
import {
  defaultPullRequestSort,
  type PullRequestSort,
} from "@fleetfrog/protocol/domain/preferences";

import { sameSecret } from "../auth/sameSecret.ts";
import { demoPullRequest, demoLimitedRepository } from "../demo/demoPullRequest.ts";
import { githubAccount, isReadable, personalPullRequests, readingsFrom } from "./githubReadings.ts";
import { actionsForHead } from "./pullRequestActions.ts";

import type { DateTime } from "effect";

import type {
  PullRequestCopy,
  PullRequestPage,
  PullRequestQuery,
  PullRequestRow,
  PullRequestStatus,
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

export function pullRequestStatus({
  draft,
  section,
  checks,
  reviewDecision,
  mergeStateStatus,
  stale,
  current = true,
  canConfirmMerge = true,
}: { readonly current?: boolean; readonly canConfirmMerge?: boolean } & Pick<
  PullRequestRow,
  "draft" | "section" | "checks" | "reviewDecision" | "mergeStateStatus" | "stale"
>): PullRequestStatus {
  if (draft) {
    return "draft";
  }

  if (mergeStateStatus === "DIRTY") {
    return "conflicts";
  }

  if (section === "review") {
    return "your-review";
  }

  if (reviewDecision === "CHANGES_REQUESTED") {
    return "changes-requested";
  }

  if (reviewDecision === "REVIEW_REQUIRED") {
    return "awaiting-review";
  }

  if (mergeStateStatus === "BEHIND") {
    return "behind";
  }

  if (mergeStateStatus === "BLOCKED") {
    return "blocked";
  }

  if (!current) {
    return "unknown";
  }

  if (
    mergeStateStatus === "CLEAN" &&
    !stale &&
    canConfirmMerge &&
    (reviewDecision === "APPROVED" || reviewDecision === null) &&
    (checks === "SUCCESS" || checks === null)
  ) {
    return "ready";
  }

  return reviewDecision === "APPROVED" ? "approved" : "open";
}

function sortValue(row: PullRequestRow, by: PullRequestSort["by"]) {
  switch (by) {
    case "opened":
      return row.createdAt?.epochMilliseconds ?? null;
    case "updated":
      return row.updatedAt?.epochMilliseconds ?? null;
    case "changes":
      return row.additions === null || row.deletions === null
        ? null
        : row.additions + row.deletions;
    case "reviewers":
      return !row.reviewers || row.reviewers.partial
        ? null
        : row.reviewers.approved.length +
            row.reviewers.changesRequested.length +
            row.reviewers.awaitingReview.length;
    case "local":
      return row.copies.length;

    case "checks":
      if (row.actions) {
        switch (row.actions) {
          case "passed":
          case "running":
          case "failed":
            return "Actions " + row.actions;
          case "needs-access":
            return "Set up";
          case "none":
            return "No runs";
          case "partial":
            return "Incomplete";
          case "unavailable":
            return "Unavailable";
          case "skipped":
            return "Skipped";
        }
      }

      switch (row.checks ?? "") {
        case "ERROR":
        case "FAILURE":
          return "Failed";
        case "EXPECTED":
          return "Pending";
        case "PENDING":
          return "Running";
        case "SUCCESS":
          return "Passed";
        default:
          return null;
      }

    case "status":
      if (row.status === "your-review") {
        return "Review requested";
      }

      return row.status === "unknown" ? "open" : row.status;
    case "author":
    case "branch":
    case "comments":
    case "title":
      return row[by];

    default: {
      const unexpected: never = by;

      return unexpected;
    }
  }
}

const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

function sortedPullRequests(
  rows: PullRequestRow[],
  { sort = defaultPullRequestSort, groupByRepo }: PullRequestQuery,
) {
  rows.sort((left, right) => {
    const a = sortValue(left, sort.by);
    const b = sortValue(right, sort.by);

    if (a === null || b === null) {
      return Number(a === null) - Number(b === null);
    }

    const compared =
      Predicate.isNumber(a) && Predicate.isNumber(b)
        ? a - b
        : collator.compare(String(a), String(b));

    return sort.descending ? -compared : compared;
  });

  return groupByRepo ? [...Map.groupBy(rows, (row) => row.label).values()].flat() : rows;
}

export function pullRequestPage(
  fleet: Fleet,
  input: PullRequestQuery,
  viewer: GithubViewer | null,
  settings: GithubSettings | null,
  latest: Readings,
  now: DateTime.Utc,
  {
    demo,
    allowed,
    watched = true,
    include,
  }: {
    readonly watched?: boolean;
    readonly include?: (row: PullRequestRow) => boolean;
    readonly demo: boolean;
    readonly allowed?: ReadonlySet<string> | undefined;
  },
): PullRequestPage {
  const connections = settings?.connections ?? [];
  const connected = demo || connections.length > 0;
  const readings = readingsFrom(settings, latest);
  const { repositories, rejected } = readings;

  const id = demo ? "visitor" : githubAccount(viewer, connections, readings, now);
  const identified = demo || (connected && Boolean(id));
  const selected = input.repositories && new Set(input.repositories);

  const machines = new Map<string, Fleet["machines"][number]>(
    fleet.machines.map((machine) => [machine.id, machine]),
  );

  const visible: Repository[] = [];
  const transferred: string[] = [];

  for (const repo of fleet.repositories) {
    if (allowed && !allowed.has(repo.key)) {
      continue;
    }

    if (
      !repositories.get(repo.key)?.transferred &&
      !repo.checkouts.some(({ checkout }) => checkout.githubTransferred)
    ) {
      visible.push(repo);
      continue;
    }

    const { identity } = repo;

    if (
      identity._tag === "Remote" &&
      identity.host === "github.com" &&
      Schema.is(GithubPath)(identity.path) &&
      (!selected || selected.has(repo.key)) &&
      (!input.machine || repo.checkouts.some(({ machineId }) => machineId === input.machine))
    ) {
      transferred.push(identity.path);
    }
  }

  const byPath = pullRequestGroups(visible, { readings: repositories, useUnmatched: !connected });

  const ignored = new Set<string>(settings?.ignored);
  const query = input.query.trim().toLowerCase();

  const sections: Record<PullRequestRow["section"], PullRequestRow[]> = {
    review: [],
    opened: [],
    other: [],
  };

  let latestReadAt: DateTime.Utc | null = null;
  let oldestStaleAt: DateTime.Utc | undefined;
  const staleBefore = now.epochMilliseconds - Math.max(300, fleet.polling.githubSeconds * 2) * 1000;
  const old = (at: DateTime.Utc) => at.epochMilliseconds < staleBefore;

  function includeReading(at: DateTime.Utc | null) {
    if (at && (!latestReadAt || at.epochMilliseconds > latestReadAt.epochMilliseconds)) {
      latestReadAt = at;
    }
  }

  let pending = 0,
    unavailable = 0,
    partial = 0,
    stale = 0;

  for (const [path, group] of byPath) {
    const repo = group.repos.find((member) => !selected || selected.has(member.key));

    if (!repo) {
      continue;
    }

    const { hub } = group;
    const reading = repositories.get(hub?.key ?? repo.key);
    const details = reading?.details;

    const current =
      demo ||
      (reading?.readable &&
        details?.repositoryId &&
        !rejected.some(({ token }) => sameSecret(token, reading.token)));

    const personalExtras = personalPullRequests(details, id);

    const summary = openPullRequests(
      hub && personalExtras.length
        ? { ...hub, pullRequests: [...hub.pullRequests, ...personalExtras] }
        : (hub ?? undefined),
      group.checkouts,
      group.matches,
      connected ? undefined : input.machine,
    );

    if (connected && !demo && !ignored.has(path.split("/")[0] ?? "")) {
      if (!reading) {
        pending++;
      } else if (!isReadable(reading)) {
        unavailable++;
      } else if (
        hub &&
        old(hub.readAt) &&
        (!oldestStaleAt || hub.readAt.epochMilliseconds < oldestStaleAt.epochMilliseconds)
      ) {
        oldestStaleAt = hub.readAt;
      }
    }

    includeReading(summary.checkedAt);

    if (hub?.onlyOwn || reading?.details?.partial || (demo && path === demoLimitedRepository)) {
      partial++;
    }

    if (
      (summary.checkedAt && old(summary.checkedAt)) ||
      summary.pullRequests.some(({ readAt }) => old(readAt))
    ) {
      stale++;
    }

    for (const { pull: pr, readAt } of summary.pullRequests) {
      const url = `https://github.com/${path}/pull/${pr.number}`;

      const detail = demo ? demoPullRequest(path, pr, readAt) : details?.byNumber.get(pr.number);

      const section: PullRequestRow["section"] =
        id && detail?.requestedUserIds.includes(id)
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
        query !== `${path} #${pr.number}` &&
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

      const state = {
        draft: detail && at.epochMilliseconds > readAt.epochMilliseconds ? detail.draft : pr.draft,
        section,
        checks: detail?.checks ?? null,
        ...(detail &&
          "checksUnavailable" in detail && {
            actions:
              detail.checksUnavailable === "denied"
                ? actionsForHead(reading?.actions, detail.sha)
                : ("unavailable" as const),
          }),
        stale: old(at),
        mergeStateStatus: current ? (detail?.mergeStateStatus ?? null) : null,
        reviewDecision: detail?.reviewDecision ?? null,
      };

      const row: PullRequestRow = {
        ...pr,
        url,
        repository: repo.key,
        label: path,
        ...state,
        author,
        status: pullRequestStatus({
          ...state,
          current: Boolean(current),
          canConfirmMerge: Boolean(detail?.canConfirmMerge),
        }),
        comments: detail?.comments ?? null,
        reviewers: detail?.reviewers ?? null,
        additions: detail?.additions ?? null,
        deletions: detail?.deletions ?? null,
        createdAt: detail?.createdAt ?? null,
        updatedAt: detail?.updatedAt ?? null,
        readAt: at,
        copies,
      };

      if (!include || include(row)) {
        sections[section].push(row);
      }
    }
  }

  const personal = sections.review.length + sections.opened.length;
  const start = input.page * localWorkPageSize;

  const rows = [
    ...sections.review,
    ...sections.opened,
    ...(input.filter === "all" || !identified ? sections.other : []),
  ];

  const limited =
    latest.failure?.reason === "RateLimited" || (latest.nearLimit && oldestStaleAt !== undefined);

  const retryAt = watched ? latest.retry?.watched : latest.retry?.idle;

  return {
    rows: sortedPullRequests(rows, input).slice(start, start + localWorkPageSize),
    ...(transferred.length > 0 && { transferred }),
    total: personal + sections.other.length,
    personal,
    identified,
    latestReadAt,

    connected,
    limited,
    ...(limited && retryAt && retryAt.epochMilliseconds > now.epochMilliseconds && { retryAt }),
    ...(oldestStaleAt && { oldestStaleAt }),
    pending,
    unavailable,
    partial,
    stale,
    failed: latest.failure?.reason === "Unavailable" || rejected.length > 0,
  };
}
