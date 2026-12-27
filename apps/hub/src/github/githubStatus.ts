import { sameSecret } from "../auth/sameSecret.ts";

import type { GithubOwnerStatus, GithubStatus } from "@fleetfrog/protocol/domain/github";

import type { Readings } from "./githubReadings.ts";
import type { GithubSettings } from "./githubStore.ts";

export function githubStatus(
  { connections, ignored }: GithubSettings,
  { repositories, rejected, tokenExpiries, checkedAt, failure }: Readings,
): GithubStatus {
  const readings = [...repositories.values()].map((reading) => ({
    ...reading,
    readable: reading.readable || reading.retained,
    renamedTo: reading.renamedTo ?? reading.pullRequests?.renamedTo,
  }));

  const moves = readings.flatMap(({ path, renamedTo, transferred }) =>
    renamedTo || transferred ? [{ path, renamedTo: renamedTo ?? null }] : [],
  );

  const connected = new Map(connections.map((connection) => [connection.owner, connection]));

  const owners = new Set([
    ...connected.keys(),
    ...readings.flatMap(({ owner, readable, transferred }) =>
      readable || transferred ? [] : [owner],
    ),
  ]);

  return {
    moves,
    owners: [...owners].toSorted().map((owner): GithubOwnerStatus => {
      const connection = connected.get(owner);
      const owned = readings.filter((reading) => reading.owner === owner && !reading.transferred);

      return {
        owner,
        token: connection
          ? {
              login: connection.login,
              rejected: rejected.some(({ token }) => sameSecret(token, connection.token)),
              expiresAt: tokenExpiries.find((expiry) => expiry.owner === owner)?.expiresAt ?? null,
            }
          : null,
        read: new Set(
          owned.flatMap(({ readable, path, renamedTo }) =>
            readable ? [(renamedTo ?? path).toLowerCase()] : [],
          ),
        ).size,
        unreadable: owned.flatMap(({ path, readable }) => (readable ? [] : [path])).toSorted(),
      };
    }),
    checkedAt,
    failure: failure?.message ?? null,
    ignored: ignored.toSorted(),
  };
}
