import { Context, Layer, SubscriptionRef } from "effect";

import { sameSecret } from "../auth/sameSecret.ts";

import type { DateTime } from "effect";

import type { GithubOwner, PullRequestReading } from "@fleetfrog/protocol/domain/github";
import type { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";

import type { ConnectionFailure } from "../connections/connectionFailure.ts";
import type { GithubConnection, GithubConnections } from "./githubStore.ts";

export interface RepositoryReading {
  readonly owner: GithubOwner;
  readonly path: string;
  readonly token: string;
  readonly readable: boolean;
  readonly pullRequests: PullRequestReading | null;
}

export interface Readings {
  readonly repositories: ReadonlyMap<RepositoryKey, RepositoryReading>;
  readonly rejected: ReadonlyArray<GithubConnection>;
  readonly checkedAt: DateTime.Utc | null;
  readonly failure: ConnectionFailure | null;
  readonly nearLimit: boolean;
}

const nothingRead: Readings = {
  repositories: new Map(),
  rejected: [],
  checkedAt: null,
  failure: null,
  nearLimit: false,
};

export function readingsFrom(
  connections: GithubConnections | null,
  { repositories, rejected, checkedAt }: Readings,
): Readings {
  if (connections === null) {
    return nothingRead;
  }

  const stored = ({ token }: { readonly token: string }) =>
    connections.some((connection) => sameSecret(connection.token, token));

  const isCurrent = (reading: RepositoryReading) => {
    const own = connections.find(({ owner }) => owner === reading.owner);

    return own === undefined ? stored(reading) : sameSecret(own.token, reading.token);
  };

  return {
    repositories: new Map([...repositories].filter(([, reading]) => isCurrent(reading))),
    rejected: rejected.filter(stored),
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
