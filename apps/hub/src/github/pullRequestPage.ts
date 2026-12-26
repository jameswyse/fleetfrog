import { localWorkPageSize } from "@fleetfrog/protocol/dashboard/localWork";
import { clonePath } from "@fleetfrog/protocol/domain/checkout";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { openPullRequests } from "@fleetfrog/protocol/domain/github";

import { demoPullRequest, demoLimitedRepository } from "../demo/demoPullRequest.ts";
import { readingsFrom } from "./githubReadings.ts";

import type { DateTime } from "effect";

import type {
  PullRequestCopy,
  PullRequestPage,
  PullRequestQuery,
  PullRequestRow,
} from "@fleetfrog/protocol/dashboard/pullRequests";
import type { Fleet, Repository } from "@fleetfrog/protocol/domain/fleet";

import type { GithubViewer } from "../auth/userStore.ts";
import type { Readings } from "./githubReadings.ts";
import type { GithubSettings } from "./githubStore.ts";

function branchCopies(
  repository: Repository,
  machines: Map<string, Fleet["machines"][number]>,
  branch: string,
  sha: string | undefined,
) {
  const copies: PullRequestCopy[] = [];
  const reported = new Map<string, PullRequestCopy>();
  const active = new Set<string>();

  for (const { machineId, checkout } of repository.checkouts) {
    const machine = machines.get(machineId);

    if (!machine || checkout.status._tag !== "Read") {
      continue;
    }

    const { git } = checkout.status;
    const current = git.head._tag === "Branch" && git.head.name === branch;
    const local = git.branches.items.find((item) => item.name === branch);

    const linked =
      !current && checkout.worktree._tag === "Main"
        ? git.worktrees.find(
            (tree) =>
              tree.branch === branch &&
              tree.state === "Present" &&
              !repository.checkouts.some(
                (entry) =>
                  entry.machineId === machineId &&
                  entry.checkout.path === tree.path &&
                  entry.checkout.status._tag === "Read",
              ),
          )
        : undefined;

    if (!current && !local && !linked) {
      continue;
    }

    const commit = current ? git.lastCommit?.sha : local?.tip?.sha;

    const copy = {
      repository: repository.key,
      machine: machineId,
      name: machineLabel(machine),
      path: linked?.path ?? checkout.path,
      awaitingScan: Boolean(linked),
      online: machine.connection._tag === "Online",
      scannedAt: checkout.scannedAt,
      branchVerified: sha !== undefined,
      matches: sha && commit ? sha === commit : null,
      parked: !current && !linked,
    };

    const clone = JSON.stringify([machineId, clonePath(checkout)]);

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

  const visible = fleet.repositories.filter((repo) => !allowed || allowed.has(repo.key));

  const byPath = new Map(
    visible.flatMap((repo) =>
      repo.identity._tag === "Remote" && repo.identity.host === "github.com"
        ? [[repo.identity.path.toLowerCase(), repo] as const]
        : [],
    ),
  );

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

  let unavailable = 0,
    partial = 0,
    stale = 0;

  for (const [path, repo] of byPath) {
    if (selected && !selected.has(repo.key)) {
      continue;
    }

    const reading = repositories.get(repo.key);
    const hub = reading?.pullRequests;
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
      repo.checkouts,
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

      if (pr.url.toLowerCase() !== url) {
        continue;
      }

      const detail = demo ? demoPullRequest(path, pr) : details?.byNumber.get(pr.number);

      const section =
        id && detail?.reviewers.includes(id)
          ? "review"
          : id && detail?.authorId === id
            ? "opened"
            : "other";

      const head = detail
        ? detail.path && byPath.get(detail.path)
        : {
            ...repo,
            checkouts: repo.checkouts.filter(({ checkout }) =>
              checkout.github?.pullRequests.some(
                (pull) =>
                  pull.number === pr.number &&
                  pull.branch === pr.branch &&
                  pull.url.toLowerCase() === url,
              ),
            ),
          };

      const copies = head
        ? branchCopies(head, machines, detail?.branch ?? pr.branch, detail?.sha)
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
          repo.label,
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
