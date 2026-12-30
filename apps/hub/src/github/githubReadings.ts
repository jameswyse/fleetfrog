import { Context, Effect, Latch, Layer, SubscriptionRef } from "effect";

import { sameSecret } from "../auth/sameSecret.ts";

import type { DateTime } from "effect";

import type { GithubOwner, PullRequestReading } from "@fleetfrog/protocol/domain/github";
import type { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";

import type { GithubViewer } from "../auth/userStore.ts";
import type { ConnectionFailure } from "../connections/connectionFailure.ts";
import type { PullRequestDetails } from "./githubApi.ts";
import type { GithubConnection, GithubSettings } from "./githubStore.ts";
import type { ActionReading } from "./pullRequestActions.ts";

export interface RepositoryReading {
  readonly actions?: ActionReading;
  readonly owner: GithubOwner;
  readonly path: string;
  readonly token: string;
  readonly readable: boolean;
  readonly retained?: boolean;
  readonly renamedTo?: string;
  readonly transferred?: true;
  readonly details?: PullRequestDetails;
  readonly pullRequests: PullRequestReading | null;
}

export const isReadable = (reading: RepositoryReading) =>
  reading.readable || reading.retained === true;

interface TokenExpiry extends Pick<GithubConnection, "owner" | "token"> {
  readonly expiresAt: DateTime.Utc | null;
}

export interface Readings {
  readonly accounts?: ReadonlyMap<string, { readonly id: string; readonly readAt: DateTime.Utc }>;
  readonly next?: number;
  readonly queue?: ReadonlyMap<RepositoryKey, GithubOwner | undefined>;
  readonly repositories: ReadonlyMap<RepositoryKey, RepositoryReading>;
  readonly rejected: ReadonlyArray<GithubConnection>;
  readonly tokenExpiries: ReadonlyArray<TokenExpiry>;
  readonly checkedAt: DateTime.Utc | null;
  readonly failure: ConnectionFailure | null;
  readonly misses?: ReadonlyMap<RepositoryKey, number>;
  readonly nearLimit: boolean;
  readonly retry?: { readonly watched: DateTime.Utc; readonly idle: DateTime.Utc };
}

const nothingRead: Readings = {
  repositories: new Map(),
  rejected: [],
  tokenExpiries: [],
  checkedAt: null,
  failure: null,
  nearLimit: false,
};

export function readingsFrom(
  settings: GithubSettings | null,
  { repositories, rejected, tokenExpiries, checkedAt, accounts }: Readings,
): Readings {
  if (settings === null || settings.connections.length === 0) {
    return nothingRead;
  }

  const { connections, ignored } = settings;

  const stored = ({ token }: { readonly token: string }) =>
    connections.some((connection) => sameSecret(connection.token, token));

  const isCurrent = (reading: RepositoryReading) => {
    if (ignored.includes(reading.owner)) {
      return false;
    }

    const own = connections.find(({ owner }) => owner === reading.owner);

    return own === undefined ? stored(reading) : sameSecret(own.token, reading.token);
  };

  return {
    accounts: new Map([...(accounts ?? [])].filter(([token]) => stored({ token }))),
    repositories: new Map([...repositories].filter(([, reading]) => isCurrent(reading))),
    rejected: connections.filter((connection) =>
      rejected.some((item) => sameSecret(item.token, connection.token)),
    ),
    tokenExpiries: connections.flatMap(({ owner, token }) => {
      const known = tokenExpiries.find((expiry) => sameSecret(expiry.token, token));

      return known === undefined ? [] : [{ owner, token, expiresAt: known.expiresAt }];
    }),
    checkedAt,
    failure: null,
    nearLimit: false,
  };
}

export function fleetReading(readings: Readings, key: RepositoryKey) {
  const reading = readings.repositories.get(key);

  if (!reading?.pullRequests) {
    return null;
  }

  const repositoryId = reading.details?.repositoryId;

  return repositoryId &&
    reading.readable &&
    !reading.transferred &&
    !reading.details.incomplete &&
    !readings.rejected.some(({ token }) => sameSecret(token, reading.token))
    ? { ...reading.pullRequests, repositoryId }
    : reading.pullRequests;
}

export function githubAccount(
  viewer: GithubViewer | null,
  connections: ReadonlyArray<GithubConnection>,
  { rejected, accounts, tokenExpiries }: Readings,
  now: DateTime.Utc,
) {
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

  return viewer?.id ?? (automatic ? candidate : undefined);
}

export function personalPullRequests(
  details: PullRequestDetails | undefined,
  id: string | undefined,
) {
  return id && details
    ? details.restricted.filter(({ number }) => {
        const detail = details.byNumber.get(number);

        return detail?.authorId === id || detail?.requestedUserIds.includes(id);
      })
    : [];
}

export class GithubRefresh extends Context.Service<GithubRefresh, Latch.Latch>()(
  "fleetfrog/GithubRefresh",
) {}

export class GithubReadings extends Context.Service<
  GithubReadings,
  SubscriptionRef.SubscriptionRef<Readings>
>()("fleetfrog/GithubReadings") {
  static readonly layer = Layer.merge(
    Layer.effect(this)(SubscriptionRef.make(nothingRead)),
    Layer.effect(GithubRefresh)(Latch.make()),
  );
}

export const readAndRefreshGithub = Effect.gen(function* () {
  yield* (yield* GithubRefresh).open;

  return yield* SubscriptionRef.get(yield* GithubReadings);
});
