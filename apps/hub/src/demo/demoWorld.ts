import { createHash } from "node:crypto";

import { DateTime, Duration } from "effect";

import { CheckoutStatus, Head, Placement, Worktree } from "@fleetfrog/protocol/domain/checkout";
import { GithubCli } from "@fleetfrog/protocol/domain/machine";
import { repositoryKey, RepositoryIdentity } from "@fleetfrog/protocol/domain/repositoryIdentity";
import { TrashId } from "@fleetfrog/protocol/domain/trash";

import { demoGithubLogin } from "./demoFleetData.ts";

import type {
  ChangedFile,
  Checkout,
  DeletedBranch,
  DroppedStash,
  FileState,
  GitStatus,
  LocalBranch,
  MergedPullRequest,
  Operation,
  PullRequest,
  Upstream,
} from "@fleetfrog/protocol/domain/checkout";
import type {
  ReportedMachineInfo,
  SystemUsage,
  LiveUsage,
} from "@fleetfrog/protocol/domain/machine";
import type { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import type { TrashedCheckout } from "@fleetfrog/protocol/domain/trash";

import type {
  DemoBranch,
  DemoCheckout,
  DemoMachine,
  DemoRemote,
  DemoRepository,
} from "./demoFleetData.ts";

interface SimCommit {
  readonly sha: string;
  readonly subject: string;
  readonly committedAt: DateTime.Utc;
}

export interface SimRemote {
  readonly spec: DemoRepository;
  readonly identity: RepositoryIdentity;
  readonly key: RepositoryKey;
  readonly originUrl: string | null;
  readonly onGithub: boolean;
  readonly history: Array<SimCommit>;
  readonly initialLength: number;
  readonly pullRequests: ReadonlyArray<PullRequest>;
  readonly mergedPullRequests: ReadonlyArray<MergedPullRequest>;
}

interface SimBranch {
  readonly name: string;
  readonly commits: ReadonlyArray<SimCommit>;
  ahead: number;
  behind: number;
  upstream: "Tracking" | "None" | "Gone";
  readonly merged: boolean;
}

export interface SimTree {
  cleared?: boolean;
  path: string;
  head: string;
  lastEditedAt?: DateTime.Utc;
  changed: Array<ChangedFile>;
  untracked: Array<string>;
  operation: Operation | null;
}

interface SimStash {
  readonly createdAt: DateTime.Utc;
  readonly message: string;
  readonly sha: string;
}

export interface SimRepository {
  readonly remote: SimRemote;
  local: number;
  fetched: number;
  readonly unpushed: Array<SimCommit>;
  readonly branches: Array<SimBranch>;
  readonly stashes: Array<SimStash>;
  readonly deletedBranches: Array<{ readonly record: DeletedBranch; readonly branch: SimBranch }>;
  readonly droppedStashes: Array<{ readonly record: DroppedStash; readonly stash: SimStash }>;
  lastFetchedAt: DateTime.Utc | null;
  placement: Placement;
  readonly main: SimTree;
  readonly linked: Array<SimTree>;
  readonly sizeBytes: number;
}

export function treesOf(repository: SimRepository): ReadonlyArray<SimTree> {
  return [repository.main, ...repository.linked];
}

interface SimTrashEntry {
  readonly item: TrashedCheckout;
  readonly repository: SimRepository;
}

export interface SimMachine {
  readonly spec: DemoMachine;
  readonly repositories: Array<SimRepository>;
  readonly trash: Array<SimTrashEntry>;
  archiveFolder: string | null;
}

export interface DemoWorld {
  readonly startedAt: DateTime.Utc;
  readonly remotes: ReadonlyMap<RepositoryKey, SimRemote>;
  readonly machines: ReadonlyArray<SimMachine>;
}

const mebibyte = 1024 * 1024;
const gibibyte = 1024 * mebibyte;

export function digest(...parts: ReadonlyArray<string>): string {
  return createHash("sha256").update(parts.join("\0")).digest("hex").slice(0, 40);
}

export function uuidFrom(...parts: ReadonlyArray<string>): string {
  const hex = digest(...parts);

  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export function repositoryKeys({ remotes }: DemoWorld, keys: ReadonlyArray<string>) {
  return keys.flatMap((key) =>
    [...remotes.values()].flatMap((remote) => (remote.spec.key === key ? [remote.key] : [])),
  );
}

export function shortSha(sha: string): string {
  return sha.slice(0, 7);
}

function minutesBefore(now: DateTime.Utc, minutes: number) {
  return DateTime.subtract(now, { minutes });
}

function originUrlOf(identity: RepositoryIdentity) {
  return identity._tag === "Remote" ? `https://${identity.host}/${identity.path}.git` : null;
}

function identityOf(remote: DemoRemote) {
  return remote._tag === "Remote"
    ? RepositoryIdentity.cases.Remote.make({ host: remote.host, path: remote.path })
    : RepositoryIdentity.cases.RootCommit.make({ sha: remote.rootCommit });
}

function createRemote(spec: DemoRepository, now: DateTime.Utc) {
  const identity = identityOf(spec.remote);

  const reach = Math.max(
    0,
    ...Object.values(spec.checkouts).map(
      (checkout) => (checkout.behind ?? 0) + (checkout.unfetched ?? 0),
    ),
  );

  const length = spec.history.length + reach;

  const history = Array.from({ length }, (_, position) => {
    const age = length - 1 - position;

    return {
      sha: digest(spec.key, "history", String(position)),
      subject: spec.history[age % spec.history.length] ?? spec.key,
      committedAt: minutesBefore(now, spec.latestMinutesAgo + age * spec.minutesBetweenCommits),
    };
  });

  const url = (number: number) =>
    identity._tag === "Remote" ? `https://${identity.host}/${identity.path}/pull/${number}` : "";

  const pulls = spec.pullRequests ?? [];

  return {
    spec,
    identity,
    key: repositoryKey(identity),
    originUrl: originUrlOf(identity),
    onGithub: identity._tag === "Remote" && identity.host === "github.com",
    history,
    initialLength: history.length,
    pullRequests: pulls
      .filter(({ merged }) => merged !== true)
      .map((pull) => ({
        number: pull.number,
        title: pull.title,
        url: url(pull.number),
        branch: pull.branch,
        draft: pull.draft ?? false,
      })),
    mergedPullRequests: pulls
      .filter(({ merged }) => merged === true)
      .map((pull) => ({
        number: pull.number,
        url: url(pull.number),
        branch: pull.branch,
        sha: digest(spec.key, "branch", pull.branch, "0"),
      })),
  };
}

function createBranch(remote: SimRemote, spec: DemoBranch, now: DateTime.Utc) {
  const upstream = spec.upstream ?? "Tracking";

  return {
    name: spec.name,
    commits: spec.commits.map((subject, index) => ({
      sha: digest(remote.spec.key, "branch", spec.name, String(index)),
      subject,
      committedAt: minutesBefore(now, spec.minutesAgo + index * 45),
    })),
    ahead: upstream === "Tracking" ? (spec.unpushed ?? 0) : 0,
    behind: upstream === "Tracking" ? (spec.behind ?? 0) : 0,
    upstream,
    merged: spec.merged ?? false,
  };
}

function fileState(code: string | undefined) {
  const states: ReadonlyArray<FileState> = [".", "M", "T", "A", "D", "R", "C", "U"];

  return states.find((state) => state === code) ?? ".";
}

function parseChanges(changes: ReadonlyArray<string>) {
  const changed: Array<ChangedFile> = [];
  const untracked: Array<string> = [];

  for (const change of changes) {
    const code = change.slice(0, 2);
    const path = change.slice(3);

    if (code === "??") {
      untracked.push(path);
    } else {
      changed.push({
        path,
        originalPath: null,
        staged: fileState(code[0]),
        unstaged: fileState(code[1]),
      });
    }
  }

  return { changed, untracked };
}

function sizeOf(folder: string) {
  return (40 + (Number.parseInt(digest(folder).slice(0, 4), 16) % 900)) * mebibyte;
}

function createRepository(
  machine: DemoMachine,
  remote: SimRemote,
  spec: DemoCheckout,
  now: DateTime.Utc,
) {
  const repository = remote.spec;
  const unfetched = spec.unfetched ?? 0;
  const fetched = remote.history.length - unfetched;
  const repositoryPath = `${machine.roots[repository.root]}/${repository.folder}`;

  const placement =
    spec.archivedDaysAgo === undefined || machine.archive === null
      ? Placement.cases.Repositories.make({})
      : Placement.cases.Archive.make({
          originalPath: repositoryPath,
          archivedAt: DateTime.subtract(now, { days: spec.archivedDaysAgo }),
        });

  const mainPath =
    placement._tag === "Archive" ? `${machine.archive}/${repository.folder}` : repositoryPath;

  const branches = [
    ...(spec.branch === undefined ? [] : [spec.branch]),
    ...(spec.branches ?? []),
    ...(spec.worktrees ?? []).map(({ branch }) => branch),
  ].map((branch) => createBranch(remote, branch, now));

  const key = `${machine.key}:${repository.key}`;

  const main: SimTree = {
    path: mainPath,
    head: spec.branch?.name ?? repository.defaultBranch,
    ...parseChanges(spec.changes ?? []),
    lastEditedAt: minutesBefore(now, 15),
    operation: spec.operation ?? null,
  };

  const linked = (spec.worktrees ?? []).map((worktree) => {
    const path = `${machine.roots[repository.root]}/${worktree.folder}`;

    return {
      path,
      head: worktree.branch.name,
      ...parseChanges(worktree.changes ?? []),
      lastEditedAt: minutesBefore(now, 45),
      operation: null,
    };
  });

  const deletedBranches = (spec.deletedBranches ?? []).map(({ name, daysAgo }) => {
    const branch = createBranch(
      remote,
      { name, commits: [`Experiment with ${name.split("/").at(-1) ?? name}`], minutesAgo: 0 },
      DateTime.subtract(now, { days: daysAgo + 3 }),
    );

    const deletedAt = DateTime.subtract(now, { days: daysAgo });
    const tip = branch.commits[0];

    return {
      record: {
        name,
        ref: `refs/fleetfrog/deleted/${DateTime.toEpochMillis(deletedAt)}/${name}`,
        sha: tip?.sha ?? "",
        subject: tip?.subject ?? "",
        deletedAt,
      },
      branch,
    };
  });

  const droppedStashes = (spec.droppedStashes ?? []).map(({ message, daysAgo }) => {
    const droppedAt = DateTime.subtract(now, { days: daysAgo });

    const stash = {
      message,
      sha: digest(key, "dropped", message),
      createdAt: minutesBefore(droppedAt, 30),
    };

    return {
      record: {
        ref: `refs/fleetfrog/stashes/${DateTime.toEpochMillis(droppedAt)}/0`,
        sha: stash.sha,
        message,
        droppedAt,
      },
      stash,
    };
  });

  return {
    remote,
    local: fetched - (spec.behind ?? 0),
    fetched,
    unpushed: (spec.unpushed ?? []).map((subject, index) => ({
      sha: digest(key, "unpushed", String(index)),
      subject,
      committedAt: minutesBefore(now, 25 + index * 40),
    })),
    branches,
    stashes: (spec.stashes ?? []).map((message, index) => ({
      message,
      sha: digest(key, message),
      createdAt: minutesBefore(now, 30 + index * 60),
    })),
    deletedBranches,
    droppedStashes,
    lastFetchedAt:
      remote.originUrl === null || spec.fetchedMinutesAgo === undefined
        ? null
        : minutesBefore(now, spec.fetchedMinutesAgo),
    placement,
    main,
    linked,
    sizeBytes: sizeOf(repository.folder),
  };
}

export function emptyRepository(options: {
  readonly remote: SimRemote;
  readonly path: string;
  readonly now: DateTime.Utc;
}): SimRepository {
  const { remote, path, now } = options;

  return {
    remote,
    local: remote.history.length,
    fetched: remote.history.length,
    unpushed: [],
    branches: [],
    stashes: [],
    deletedBranches: [],
    droppedStashes: [],
    lastFetchedAt: remote.originUrl === null ? null : now,
    placement: Placement.cases.Repositories.make({}),
    main: {
      path,
      head: remote.spec.defaultBranch,
      changed: [],
      untracked: [],
      operation: null,
    },
    linked: [],
    sizeBytes: sizeOf(remote.spec.folder),
  };
}

function trashedRepository(
  machine: DemoMachine,
  item: DemoMachine["trash"][number],
  now: DateTime.Utc,
) {
  const remote = createRemote(
    {
      key: `${machine.key}:trash:${item.folder}`,
      remote: item.remote,
      folder: item.folder,
      root: "repositories",
      defaultBranch: item.branch,
      history: [item.subject],
      minutesBetweenCommits: 60,
      latestMinutesAgo: item.committedDaysAgo * 24 * 60,
      checkouts: {},
    },
    now,
  );

  const path = `${machine.roots.repositories}/${item.folder}`;

  const repository = {
    ...emptyRepository({ remote, path, now }),
    sizeBytes: item.sizeMiB * mebibyte,
  };

  return {
    item: {
      id: TrashId.make(uuidFrom(machine.key, "trash", item.folder)),
      originalPath: path,
      identity: remote.identity,
      directoryName: item.folder,
      branch: item.branch,
      lastCommit: remote.history.at(-1) ?? null,
      trashedAt: DateTime.subtract(now, { days: item.trashedDaysAgo }),
      sizeBytes: repository.sizeBytes,
      worktrees: [],
    },
    repository,
  };
}

export function buildWorld(options: {
  readonly machines: ReadonlyArray<DemoMachine>;
  readonly repositories: ReadonlyArray<DemoRepository>;
  readonly now: DateTime.Utc;
}): DemoWorld {
  const { now } = options;
  const remotes = new Map<RepositoryKey, SimRemote>();
  const bySpec = new Map<string, SimRemote>();

  for (const spec of options.repositories) {
    const remote = createRemote(spec, now);

    remotes.set(remote.key, remote);
    bySpec.set(spec.key, remote);
  }

  const machines = options.machines.map((machine) => ({
    spec: machine,
    repositories: options.repositories.flatMap((spec) => {
      const checkout = spec.checkouts[machine.key];
      const remote = bySpec.get(spec.key);

      return checkout === undefined || remote === undefined
        ? []
        : [createRepository(machine, remote, checkout, now)];
    }),
    trash: machine.trash.map((item) => trashedRepository(machine, item, now)),
    archiveFolder: machine.archive,
  }));

  return { startedAt: now, remotes, machines };
}

export function defaultTip(repository: SimRepository): SimCommit | null {
  return repository.unpushed[0] ?? repository.remote.history[repository.local - 1] ?? null;
}

export function branchTip(repository: SimRepository, name: string): SimCommit | null {
  if (name === repository.remote.spec.defaultBranch) {
    return defaultTip(repository);
  }

  return repository.branches.find((branch) => branch.name === name)?.commits[0] ?? null;
}

export function upstreamOf(repository: SimRepository, name: string): Upstream | null {
  const { defaultBranch } = repository.remote.spec;

  if (repository.remote.originUrl === null) {
    return null;
  }

  if (name === defaultBranch) {
    return {
      name: `origin/${defaultBranch}`,
      ahead: repository.unpushed.length,
      behind: repository.fetched - repository.local,
      gone: false,
    };
  }

  const branch = repository.branches.find((candidate) => candidate.name === name);

  if (branch === undefined || branch.upstream === "None") {
    return null;
  }

  return {
    name: `origin/${name}`,
    ahead: branch.ahead,
    behind: branch.behind,
    gone: branch.upstream === "Gone",
  };
}

export function localCommitsOf(branch: SimBranch): number {
  if (branch.upstream === "Tracking") {
    return branch.ahead;
  }

  return branch.upstream === "Gone" && branch.merged ? 0 : branch.commits.length;
}

function localBranches(repository: SimRepository) {
  const { defaultBranch } = repository.remote.spec;
  const tip = defaultTip(repository);

  const main: LocalBranch = {
    name: defaultBranch,
    upstream: upstreamOf(repository, defaultBranch),
    tip:
      tip === null
        ? null
        : {
            ...tip,
            merged: false,
            pushed: repository.unpushed.length === 0 && repository.remote.originUrl !== null,
            localCommits: repository.unpushed.length,
          },
  };

  const others = repository.branches.map((branch) => {
    const head = branch.commits[0];

    const localCommits = localCommitsOf(branch);

    return {
      name: branch.name,
      upstream: upstreamOf(repository, branch.name),
      tip:
        head === undefined
          ? null
          : {
              ...head,
              merged: branch.merged,
              pushed: branch.upstream !== "None" && localCommits === 0,
              localCommits,
            },
    };
  });

  return [main, ...others].toSorted((left, right) => left.name.localeCompare(right.name));
}

export function renderCheckouts(machine: SimMachine, now: DateTime.Utc): Array<Checkout> {
  return machine.repositories.flatMap((repository) => {
    const { remote, main } = repository;
    const branches = localBranches(repository);
    const trackingTip = remote.history[repository.fetched - 1];
    const remoteTip = remote.history.at(-1);

    const github =
      remote.onGithub && remoteTip !== undefined
        ? {
            defaultBranch: remote.spec.defaultBranch,
            remoteSha: remoteTip.sha,
            trackingSha: trackingTip?.sha ?? null,
            pullRequests: remote.pullRequests,
            mergedPullRequests: remote.mergedPullRequests,
            checkedAt: minutesBefore(now, 4),
          }
        : null;

    return treesOf(repository).map((tree) => {
      const tip = branchTip(repository, tree.head);

      const git: GitStatus = {
        head: Head.cases.Branch.make({
          name: tree.head,
          upstream: upstreamOf(repository, tree.head),
        }),
        operation: tree.operation,
        lastCommit: tip,
        ...((tree.changed.length || tree.untracked.length) &&
          tree.lastEditedAt && { lastEditedAt: tree.lastEditedAt }),
        changed: { items: tree.changed, total: tree.changed.length },
        untracked: { items: tree.untracked, total: tree.untracked.length },
        stashes: {
          items: repository.stashes.map((stash, index) => ({ index, ...stash })),
          total: repository.stashes.length,
        },
        branches: { items: branches, total: branches.length },
        defaultBranch: remote.originUrl === null ? null : remote.spec.defaultBranch,
        deletedBranches: {
          items: repository.deletedBranches.map(({ record }) => record),
          total: repository.deletedBranches.length,
        },
        droppedStashes: {
          items: repository.droppedStashes.map(({ record }) => record),
          total: repository.droppedStashes.length,
        },
        worktrees:
          tree === main
            ? repository.linked.map((linked) => ({
                path: linked.path,
                branch: linked.head,
                state: "Present" as const,
              }))
            : [],
        lastFetchedAt: repository.lastFetchedAt,
      };

      return {
        path: tree.path,
        identity: remote.identity,
        originUrl: remote.originUrl,
        directoryName: tree.path.split("/").at(-1) ?? remote.spec.folder,
        worktree:
          tree === main
            ? Worktree.cases.Main.make({})
            : Worktree.cases.Linked.make({ mainPath: main.path }),
        placement: repository.placement,
        status: CheckoutStatus.cases.Read.make({ git }),
        github,
        scannedAt: now,
      };
    });
  });
}

export function renderTrash(machine: SimMachine): Array<TrashedCheckout> {
  return machine.trash.map(({ item }) => item);
}

export function machineInfo(
  spec: DemoMachine,
  now: DateTime.Utc,
  agentVersion: string,
): ReportedMachineInfo {
  return {
    hostname: spec.hostname,
    prettyName: spec.prettyName,
    platform: spec.platform,
    homeDirectory: spec.home,
    agentVersion,
    agentRuntime: "rust",
    githubCli: GithubCli.cases.Available.make({ login: demoGithubLogin }),
    system: {
      os: spec.os,
      model: spec.model,
      kind: spec.kind,
      hypervisor: spec.hypervisor,
      architecture: spec.architecture,
      cpu: spec.cpu,
      memoryBytes: spec.memoryGiB * gibibyte,
      bootedAt: DateTime.subtract(now, { days: spec.bootedDaysAgo }),
      versions: {
        git: spec.gitVersion,
        ...(spec.purpose === "development" && {
          nodejs: spec.key === "macbook" ? "24.11.0" : "22.19.0",
          pnpm: "10.18.0",
          docker: "28.5.1",
        }),
      },
    },
  };
}

const minutesInDay = 24 * 60;

export function sampleUsage(
  spec: DemoMachine,
  now: DateTime.Utc,
  { until = now }: { readonly until?: DateTime.Utc } = {},
): SystemUsage {
  const daysEarlier = Duration.toDays(DateTime.distance(now, until));
  const minutes = DateTime.toEpochMillis(now) / 60_000;
  const wobble = (period: number) => Math.sin(minutes / period + spec.load);
  const load = (base: number) => Math.max(0.05, Math.round(base * 100) / 100);

  const local = (minutes + 600) % minutesInDay;
  const shift = spec.purpose === "development" ? local >= 450 && local < 1150 : true;

  const random = (period: number) => {
    const n = Math.sin(Math.floor(minutes / period) * 17.3 + spec.load) * 10007;

    return n - Math.floor(n);
  };

  const build = random(43) > 0.72;
  const activity = shift ? 0.47 + random(89) + (build ? 1.3 : 0) : 0.15;

  const latestLoad = Math.min(
    spec.cpu.cores,
    load(spec.load * activity * (0.82 + 0.36 * random(6))),
  );

  return {
    cpuUsedShare: latestLoad / spec.cpu.cores,
    disks: spec.disks.map(
      ({ name, totalGiB, freeGiB, purgeableGiB = 0, growthGiBPerDay = 0 }, index) => ({
        name,
        holdsHome: index === 0,
        totalBytes: totalGiB * gibibyte,
        freeBytes: (freeGiB + growthGiBPerDay * daysEarlier) * gibibyte,
        purgeableBytes: purgeableGiB * gibibyte,
      }),
    ),
    memoryUsedBytes: Math.round(
      Math.min(
        spec.memoryGiB,
        spec.memoryUsedGiB *
          (0.77 +
            (shift ? 0.18 : 0) +
            0.13 * ((minutes % 290) / 290) +
            (build && shift ? 0.07 : 0)),
      ) * gibibyte,
    ),
    loadAverage: [latestLoad, load(spec.load * (1 + 0.15 * wobble(11))), load(spec.load)],
    networkSpeed: {
      receivedBytesPerSecond: Math.round(latestLoad * (1.4 + wobble(5) + 0.3 * wobble(41)) * 1e6),
      sentBytesPerSecond: Math.round(latestLoad * (0.4 + 0.3 * wobble(13)) * 1e6),
    },
    networkLink: spec.networkLink,
    ...(spec.hypervisor === null && {
      ...(spec.key === "macbook" && {
        gpuUsedShare: shift ? (build ? 0.47 : 0.04) + 0.19 * random(14) : 0.01,
      }),
      cpuCelsius: 38 + 60 * (latestLoad / spec.cpu.cores) + 1.5 * wobble(9),
    }),
    sampledAt: now,
  };
}

export function sampleLiveUsage(spec: DemoMachine, now: DateTime.Utc): LiveUsage {
  const {
    disks: _disks,
    sampledAt: _sampledAt,
    networkLink: _networkLink,
    ...usage
  } = sampleUsage(spec, now);

  const seconds = DateTime.toEpochMillis(now) / 1000;

  const flicker = 1 + 0.18 * Math.sin(seconds / 3.1 + spec.load) + 0.12 * Math.sin(seconds / 1.7);

  return {
    ...usage,
    cpuUsedShare: usage.cpuUsedShare === null ? null : Math.min(1, usage.cpuUsedShare * flicker),
    ...(usage.networkSpeed && {
      networkSpeed: {
        receivedBytesPerSecond: Math.round(usage.networkSpeed.receivedBytesPerSecond * flicker),
        sentBytesPerSecond: Math.round(usage.networkSpeed.sentBytesPerSecond * flicker),
      },
    }),
  };
}
