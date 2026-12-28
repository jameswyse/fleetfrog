import { Context, Layer, SubscriptionRef } from "effect";

import { sameSecret } from "../auth/sameSecret.ts";

import type { DateTime } from "effect";

import type { GithubOwner, PullRequestReading } from "@fleetfrog/protocol/domain/github";
import type { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";

import type { ConnectionFailure } from "../connections/connectionFailure.ts";
import type { PullRequestDetails } from "./githubApi.ts";
import type { GithubConnection, GithubSettings } from "./githubStore.ts";

export interface RepositoryReading {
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

export class GithubReadings extends Context.Service<
  GithubReadings,
  SubscriptionRef.SubscriptionRef<Readings>
>()("fleetfrog/GithubReadings") {
  static readonly layer = Layer.effect(this)(SubscriptionRef.make(nothingRead));
}
