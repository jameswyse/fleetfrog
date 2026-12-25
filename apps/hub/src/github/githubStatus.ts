import { sameSecret } from "../auth/sameSecret.ts";

import type { GithubOwnerStatus, GithubStatus } from "@fleetfrog/protocol/domain/github";

import type { Readings } from "./githubReadings.ts";
import type { GithubSettings } from "./githubStore.ts";

export function githubStatus(
  { connections, ignored }: GithubSettings,
  { repositories, rejected, tokenExpiries, checkedAt, failure }: Readings,
): GithubStatus {
  const readings = [...repositories.values()];

  const connected = new Map(connections.map((connection) => [connection.owner, connection]));

  const owners = new Set([
    ...connected.keys(),
    ...readings.flatMap(({ owner, readable }) => (readable ? [] : [owner])),
  ]);

  return {
    owners: [...owners].toSorted().map((owner): GithubOwnerStatus => {
      const connection = connected.get(owner);
      const owned = readings.filter((reading) => reading.owner === owner);

      return {
        owner,
        token: connection
          ? {
              login: connection.login,
              rejected: rejected.some(({ token }) => sameSecret(token, connection.token)),
              expiresAt: tokenExpiries.find((expiry) => expiry.owner === owner)?.expiresAt ?? null,
            }
          : null,
        read: owned.filter(({ readable }) => readable).length,
        unreadable: owned.flatMap(({ path, readable }) => (readable ? [] : [path])).toSorted(),
      };
    }),
    checkedAt,
    failure: failure?.message ?? null,
    ignored: ignored.toSorted(),
  };
}
