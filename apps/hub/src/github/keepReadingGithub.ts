import { Array, DateTime, Duration, Effect, Option, Order, Result, SubscriptionRef } from "effect";

import { GithubOwner } from "@fleetfrog/protocol/domain/github";

import { sameSecret } from "../auth/sameSecret.ts";
import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { unavailable } from "../connections/connectionFailure.ts";
import { followConnection, retryDelay, unwatchedDelay } from "../connections/followConnection.ts";
import { PollingStore } from "../settings/pollingStore.ts";
import { readPullRequests, readTokenExpiry, repositoriesPerRequest } from "./githubApi.ts";
import { readWorkflowRuns } from "./githubJobsApi.ts";
import { GithubReadings, readingsFrom } from "./githubReadings.ts";
import { GithubStore } from "./githubStore.ts";

import type { Repository } from "@fleetfrog/protocol/domain/fleet";
import type { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";

import type { ConnectionFailure } from "../connections/connectionFailure.ts";
import type { Readings, RepositoryReading } from "./githubReadings.ts";
import type { GithubConnection, GithubSettings } from "./githubStore.ts";
import type { ActionReading } from "./pullRequestActions.ts";

const batchesPerPass = 3;

const savedInterval = (seconds: number) =>
  Duration.max(Duration.seconds(seconds), Duration.minutes(1));

const longestWhileOpen = Duration.minutes(2);

interface KnownRepository {
  readonly key: RepositoryKey;
  readonly path: string;
  readonly owner: GithubOwner;
  readonly name: string;
  readonly agentTransferred: boolean;
}

function onGithub({ key, identity, checkouts }: Repository): ReadonlyArray<KnownRepository> {
  if (identity._tag !== "Remote" || identity.host !== "github.com") {
    return [];
  }

  const { path } = identity;
  const [owner, name, ...rest] = path.split("/");

  return owner && name && rest.length === 0
    ? [
        {
          key,
          path,
          owner: GithubOwner.make(owner),
          name,
          agentTransferred: checkouts.some(({ checkout }) => checkout.githubTransferred),
        },
      ]
    : [];
}

const readWith = Effect.fn("GitHub.readWith")(function* (
  token: string,
  repositories: ReadonlyArray<KnownRepository>,
) {
  const answers = [];
  const missed = new Set<RepositoryKey>();
  let account: { readonly id: string; readonly readAt: DateTime.Utc } | undefined;
  let requests = 0;
  let failure: ConnectionFailure | null = null;
  let nearLimit = false;

  for (const batch of repositories.length
    ? Array.chunksOf(repositories, repositoriesPerRequest)
    : [[]]) {
    requests++;
    const outcome = yield* Effect.result(readPullRequests(token, batch));

    if (Result.isSuccess(outcome)) {
      const readAt = yield* DateTime.now;
      answers.push(...outcome.success.answers.map((answered) => ({ ...answered, readAt })));
      ({ nearLimit } = outcome.success);

      if (outcome.success.viewer) {
        account = { id: outcome.success.viewer.id, readAt };
      }
    }

    const problem = Result.isFailure(outcome) ? outcome.failure : outcome.success.failure;

    if (problem) {
      const { reason, status } = problem;

      if (reason === "Unavailable" && (status === undefined || status === 408 || status >= 500)) {
        for (const { key } of batch) {
          missed.add(key);
        }
      } else {
        failure = problem;
      }
    }

    if (nearLimit || (failure && failure.reason !== "Unavailable")) {
      break;
    }
  }

  return { answers, missed, failure, nearLimit, requests, account };
});

const longestWait = Order.mapInput(Duration.Order, ({ wait }: ConnectionFailure) => wait);

function ownerRevealed(owner: GithubOwner, privateOwners: ReadonlyArray<GithubOwner>) {
  return privateOwners.includes(owner) ? owner : (privateOwners[0] ?? owner);
}

const withOwner =
  ({ token, owner }: Pick<GithubConnection, "token" | "owner">) =>
  (settings: GithubSettings | null) =>
    settings === null ||
    settings.ignored.includes(owner) ||
    settings.connections.some((connection) => connection.owner === owner)
      ? settings
      : {
          ...settings,
          connections: settings.connections.map((connection) =>
            sameSecret(connection.token, token) ? { ...connection, owner } : connection,
          ),
        };

const readMissingExpiry = Effect.fnUntraced(function* ({ owner, token }: GithubConnection) {
  const readings = yield* GithubReadings;
  const { tokenExpiries } = yield* SubscriptionRef.get(readings);

  if (tokenExpiries.some((expiry) => sameSecret(expiry.token, token))) {
    return;
  }

  const expiry = yield* Effect.option(readTokenExpiry(token));

  if (Option.isSome(expiry)) {
    yield* SubscriptionRef.update(readings, (current) => ({
      ...current,
      tokenExpiries: [...current.tokenExpiries, { owner, token, expiresAt: expiry.value }],
    }));
  }
});

const readEveryRepository = Effect.fn("GitHub.readEveryRepository")(function* ({
  connections,
  ignored,
}: GithubSettings) {
  if (connections.length === 0) {
    return;
  }

  const store = yield* GithubStore;
  const readings = yield* GithubReadings;
  const fleet = yield* FleetFeed.use(({ current }) => current("admin"));

  const known = fleet.repositories
    .flatMap(onGithub)
    .filter(({ owner }) => !ignored.includes(owner));

  const earlier = yield* SubscriptionRef.get(readings);

  const repositories = new Map<RepositoryKey, RepositoryReading>(
    known.flatMap(({ key }) => {
      const reading = earlier.repositories.get(key);

      return reading === undefined ? [] : [[key, reading] as const];
    }),
  );

  const byKey = new Map(known.map((repo) => [repo.key, repo]));
  const queue = new Map(earlier.queue);
  const misses = new Map(earlier.misses);

  for (const key of queue.keys()) {
    if (!byKey.has(key)) {
      queue.delete(key);
      misses.delete(key);
    }
  }

  for (const { key } of known) {
    if (!queue.has(key)) {
      queue.set(key, undefined);
    }
  }

  const selected = [...queue.keys()].flatMap((key) => byKey.get(key) ?? []);

  const accounts = new Map(earlier.accounts);
  const oldestProof = DateTime.subtract(yield* DateTime.now, { hours: 1 });
  const rejected = new Set(earlier.rejected);
  const answered: Array<GithubConnection> = [];
  let revealed: Pick<GithubConnection, "token" | "owner"> | null = null;
  let { checkedAt } = earlier;
  const failures: Array<ConnectionFailure> = [];
  let nearLimit = false;

  const owners = new Set(connections.map((connection) => connection.owner));
  const readElsewhere = new Set<RepositoryKey>();

  let budget = batchesPerPass;
  let actionsBudget = Duration.seconds(20);
  let next = earlier.next ?? 0;

  for (const connection of [...connections.slice(next), ...connections.slice(0, next)]) {
    const { token } = connection;

    next = (next + 1) % connections.length;

    const candidates = selected.filter(({ key, owner }) => {
      const retry = queue.get(key);

      return (
        owner === connection.owner ||
        (!owners.has(owner) &&
          !readElsewhere.has(key) &&
          (!retry || !owners.has(retry) || retry === connection.owner))
      );
    });

    const proof = accounts.get(token);

    if (!candidates.length && rejected.has(connection)) {
      continue;
    }

    if (!candidates.length && proof && DateTime.isGreaterThan(proof.readAt, oldestProof)) {
      answered.push(connection);
      continue;
    }

    const result = yield* readWith(token, candidates.slice(0, budget * repositoriesPerRequest));

    for (const { key } of candidates.slice(0, result.requests * repositoriesPerRequest)) {
      queue.delete(key);
      queue.set(key, connections[next]?.owner);

      const previous = repositories.get(key);

      if (
        (result.failure || result.missed.has(key)) &&
        previous?.details?.repositoryId &&
        sameSecret(previous.token, token)
      ) {
        const { repositoryId, ...details } = previous.details;
        repositories.set(key, { ...previous, details });
      }

      if (result.missed.has(key)) {
        misses.set(key, (earlier.misses?.get(key) ?? 0) + 1);
      } else {
        misses.delete(key);
      }
    }

    budget -= result.requests;

    if (result.account) {
      rejected.delete(connection);
      accounts.set(token, result.account);
    }

    nearLimit ||= result.nearLimit;

    const workflows = new Map<string, ActionReading>();
    let skipActions = result.failure !== null;

    for (const {
      repository,
      answer,
      readAt,
      transferred,
      nameWithOwner,
      isPrivate,
    } of result.answers) {
      const { key, owner, path } = repository;
      const previous = repositories.get(key);
      checkedAt = readAt;

      if (transferred || repository.agentTransferred) {
        readElsewhere.add(key);
        repositories.set(key, {
          owner,
          path,
          token,
          readable: false,
          transferred: true,
          pullRequests: null,
        });
        continue;
      }

      if (!nameWithOwner) {
        repositories.set(key, {
          ...previous,
          owner,
          path,
          token: previous?.token ?? token,
          readable: false,
          retained: false,
          pullRequests: previous?.pullRequests ?? null,
        });
        continue;
      }

      const renamed =
        nameWithOwner.toLowerCase() !== path.toLowerCase() ? { renamedTo: nameWithOwner } : {};

      const cached = previous?.pullRequests;

      if (
        !answer ||
        (answer.details.incomplete &&
          previous?.details &&
          !previous.details.incomplete &&
          (!sameSecret(previous.token, token) || cached?.onlyOwn === answer.onlyOwn))
      ) {
        repositories.set(key, {
          owner,
          path,
          token: previous?.token ?? token,
          readable: false,
          retained: Boolean(answer && cached),
          ...(!cached && renamed),
          ...(previous?.details && { details: previous.details }),
          pullRequests: cached
            ? {
                key,
                onlyOwn: cached.onlyOwn,
                readAt: cached.readAt,
                pullRequests: cached.pullRequests,
                ...renamed,
              }
            : null,
        });
        continue;
      }

      const { repositoryId, byNumber } = answer.details;
      const identity = repositoryId ?? nameWithOwner.toLowerCase();
      let actions = workflows.get(identity);

      if (
        !actions &&
        isPrivate &&
        !skipActions &&
        !nearLimit &&
        Duration.isPositive(actionsBudget)
      ) {
        const heads = new Set(
          byNumber
            .values()
            .filter((pull) => pull.checksUnavailable === "denied" && pull.sha)
            .map((pull) => pull.sha),
        );

        if (heads.size) {
          const head = heads.size === 1 ? heads.values().next().value : undefined;

          const cachedRuns =
            repositoryId &&
            previous?.details?.repositoryId === repositoryId &&
            sameSecret(previous.token, token) &&
            previous.actions?.head === head
              ? previous.actions?.page
              : undefined;

          const [elapsed, runs] = yield* readWorkflowRuns(
            token,
            nameWithOwner,
            head,
            cachedRuns,
          ).pipe(
            Effect.timeoutOrElse({
              duration: actionsBudget,
              orElse: () => Effect.fail(unavailable("GitHub Actions took too long to answer.")),
            }),
            Effect.result,
            Effect.timed,
          );

          actionsBudget = Duration.subtract(actionsBudget, elapsed);

          if (Result.isSuccess(runs)) {
            nearLimit ||= runs.success.nearLimit;
            actions = {
              head,
              page: runs.success.page,
              needsAccess: runs.success.needsAccess === true,
            };
          } else {
            actions = { head, page: undefined, needsAccess: false };
            skipActions = runs.failure.reason === "TokenRejected";

            if (runs.failure.reason === "RateLimited") {
              failures.push(runs.failure);
              nearLimit = true;
            }
          }

          workflows.set(identity, actions);
        }
      }

      if (actions) {
        queue.delete(key);
      }

      queue.set(key, undefined);
      readElsewhere.add(key);
      repositories.set(key, {
        owner,
        path,
        token,
        readable: true,
        details: answer.details,
        ...(actions && { actions }),
        pullRequests: {
          key,
          onlyOwn: answer.onlyOwn,
          pullRequests: answer.pullRequests,
          readAt,
          ...renamed,
        },
      });
    }

    if (result.failure?.reason === "TokenRejected") {
      rejected.add(connection);

      if (!budget) {
        break;
      }

      continue;
    }

    if (result.failure !== null) {
      failures.push(result.failure);
    } else if (!result.missed.size) {
      answered.push(connection);
    }

    const owner = ownerRevealed(
      connection.owner,
      result.answers.flatMap(({ repository, isPrivate }) => (isPrivate ? [repository.owner] : [])),
    );

    if (owner !== connection.owner) {
      revealed = { token, owner };
    }

    if (!budget || nearLimit) {
      break;
    }
  }

  if (!failures.length && misses.values().some((count) => count >= 3)) {
    failures.push(unavailable("Pull requests may be out of date. The hub will try again."));
  }

  const failure = Array.isArrayNonEmpty(failures) ? Array.max(failures, longestWait) : null;

  if (misses.size > 0) {
    checkedAt = earlier.checkedAt ?? checkedAt;
  } else if (failure === null && rejected.size === 0) {
    checkedAt = yield* DateTime.now;
  }

  const conserving = nearLimit || (earlier.nearLimit && (failure !== null || misses.size > 0));
  let retry: Readings["retry"];

  if (conserving || failure?.reason === "RateLimited") {
    const { githubSeconds } = yield* SubscriptionRef.get((yield* PollingStore).settings);
    const pause = failure ? retryDelay(failure) : Duration.zero;

    const now = yield* DateTime.now;
    const delay = Duration.max(savedInterval(githubSeconds), pause);
    const idle = unwatchedDelay({ failing: failure !== null || misses.size > 0 });

    retry = {
      watched: DateTime.addDuration(now, delay),
      idle: DateTime.addDuration(now, Duration.max(delay, idle)),
    };
  }

  yield* SubscriptionRef.set(readings, {
    repositories,
    rejected: [...rejected],
    accounts,
    next,
    queue,
    tokenExpiries: earlier.tokenExpiries,
    checkedAt,
    misses,
    failure,
    nearLimit: conserving,
    ...(retry && { retry }),
  });

  if (!nearLimit) {
    yield* Effect.forEach(answered, readMissingExpiry, { discard: true });
  }

  if (revealed !== null && !retry) {
    yield* store.save(withOwner(revealed), () => Effect.void);
  }
});

export const keepReadingGithub = Effect.gen(function* () {
  const { connection } = yield* GithubStore;
  const readings = yield* GithubReadings;
  const { settings } = yield* PollingStore;

  const requestsToSpare = SubscriptionRef.get(readings).pipe(
    Effect.map(({ failure, nearLimit }) => !nearLimit && failure?.reason !== "RateLimited"),
  );

  return yield* followConnection({
    connection,
    readings,
    readingsFrom,
    read: readEveryRepository,
    interval: Effect.gen(function* () {
      const { githubSeconds } = yield* SubscriptionRef.get(settings);
      const saved = savedInterval(githubSeconds);

      return (yield* requestsToSpare) ? Duration.min(saved, longestWhileOpen) : saved;
    }),
    freshFor: Effect.succeed(Duration.infinity),
    unwatched: true,
    isFailing: ({ failure, misses }) => failure !== null || Boolean(misses?.size),
    task: "Reading pull requests from GitHub",
  });
});
