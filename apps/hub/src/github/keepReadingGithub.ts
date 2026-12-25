import { Array, DateTime, Duration, Effect, Option, Order, Result, SubscriptionRef } from "effect";

import { GithubOwner } from "@fleetfrog/protocol/domain/github";

import { sameSecret } from "../auth/sameSecret.ts";
import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { followConnection } from "../connections/followConnection.ts";
import { PollingStore } from "../settings/pollingStore.ts";
import { readPullRequests, readTokenExpiry, repositoriesPerRequest } from "./githubApi.ts";
import { GithubReadings, readingsFrom } from "./githubReadings.ts";
import { GithubStore } from "./githubStore.ts";

import type {
  RepositoryIdentity,
  RepositoryKey,
} from "@fleetfrog/protocol/domain/repositoryIdentity";

import type { ConnectionFailure } from "../connections/connectionFailure.ts";
import type { RepositoryReading } from "./githubReadings.ts";
import type { GithubConnection, GithubSettings } from "./githubStore.ts";

const shortestInterval = Duration.minutes(1);
const longestWhileOpen = Duration.minutes(2);

interface KnownRepository {
  readonly key: RepositoryKey;
  readonly path: string;
  readonly owner: GithubOwner;
  readonly name: string;
}

function onGithub({
  key,
  identity,
}: {
  readonly key: RepositoryKey;
  readonly identity: RepositoryIdentity;
}): ReadonlyArray<KnownRepository> {
  if (identity._tag !== "Remote" || identity.host !== "github.com") {
    return [];
  }

  const { path } = identity;
  const [owner, name, ...rest] = path.split("/");

  return owner && name && rest.length === 0
    ? [{ key, path, owner: GithubOwner.make(owner), name }]
    : [];
}

const readWith = Effect.fn("GitHub.readWith")(function* (
  token: string,
  repositories: ReadonlyArray<KnownRepository>,
) {
  const answers = [];
  let failure: ConnectionFailure | null = null;
  let nearLimit = false;

  for (const batch of Array.chunksOf(repositories, repositoriesPerRequest)) {
    const outcome = yield* Effect.result(readPullRequests(token, batch));

    if (Result.isSuccess(outcome)) {
      const readAt = yield* DateTime.now;
      answers.push(...outcome.success.answers.map((answered) => ({ ...answered, readAt })));
      ({ nearLimit } = outcome.success);
      continue;
    }

    failure = outcome.failure;

    if (failure.reason !== "Unavailable") {
      break;
    }
  }

  return { answers, failure, nearLimit };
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

  const rejected: Array<GithubConnection> = [];
  const answered: Array<GithubConnection> = [];
  let revealed: Pick<GithubConnection, "token" | "owner"> | null = null;
  let { checkedAt } = earlier;
  const failures: Array<ConnectionFailure> = [];
  let nearLimit = false;

  let withoutToken = known.filter(
    ({ owner }) => !connections.some((connection) => connection.owner === owner),
  );

  for (const connection of connections) {
    const { token } = connection;
    const own = known.filter(({ owner }) => owner === connection.owner);
    const result = yield* readWith(token, [...own, ...withoutToken]);

    nearLimit ||= result.nearLimit;

    const read = new Set<RepositoryKey>();

    for (const { repository, answer, readAt } of result.answers) {
      const { key, owner, path } = repository;
      const previous = repositories.get(key);
      checkedAt = readAt;

      if (answer === null) {
        repositories.set(key, {
          owner,
          path,
          token: previous?.token ?? token,
          readable: false,
          pullRequests: previous?.pullRequests ?? null,
        });
        continue;
      }

      read.add(key);
      repositories.set(key, {
        owner,
        path,
        token,
        readable: true,
        pullRequests: { key, ...answer, readAt },
      });
    }

    withoutToken = withoutToken.filter(({ key }) => !read.has(key));

    if (result.failure?.reason === "TokenRejected") {
      rejected.push(connection);
      continue;
    }

    if (result.failure !== null) {
      failures.push(result.failure);
    } else {
      answered.push(connection);
    }

    const owner = ownerRevealed(
      connection.owner,
      result.answers.flatMap(({ repository, isPrivate }) => (isPrivate ? [repository.owner] : [])),
    );

    if (owner !== connection.owner) {
      revealed = { token, owner };
    }
  }

  const failure = Array.isArrayNonEmpty(failures) ? Array.max(failures, longestWait) : null;

  yield* SubscriptionRef.set(readings, {
    repositories,
    rejected,
    tokenExpiries: earlier.tokenExpiries,
    checkedAt: failure === null && rejected.length === 0 ? yield* DateTime.now : checkedAt,
    failure,
    nearLimit: nearLimit || (failure !== null && earlier.nearLimit),
  });

  yield* Effect.forEach(answered, readMissingExpiry, { discard: true });

  if (revealed !== null) {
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
      const saved = Duration.max(Duration.seconds(githubSeconds), shortestInterval);

      return (yield* requestsToSpare) ? Duration.min(saved, longestWhileOpen) : saved;
    }),
    freshFor: requestsToSpare.pipe(
      Effect.map((toSpare) => (toSpare ? shortestInterval : Duration.infinity)),
    ),
    task: "Reading pull requests from GitHub",
  });
});
