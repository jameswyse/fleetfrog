import { DateTime, Duration } from "effect";

import { sameSecret } from "../auth/sameSecret.ts";
import { clear, describeDay, expiresSoon, holding, unknown } from "./alertAnswer.ts";

import type { GithubOwner } from "@fleetfrog/protocol/domain/github";

import type { ConnectionFailure } from "../connections/connectionFailure.ts";
import type { Readings as GithubReadings } from "../github/githubReadings.ts";
import type { GithubConnection } from "../github/githubStore.ts";
import type { AlertAnswer } from "./alertAnswer.ts";

const longestOutage = Duration.hours(1);

export interface ConnectedIntegration {
  readonly key: "tailscale" | "github" | "boat" | "exeDev" | "fly";
  readonly name: string;
  readonly secretName: string;
  readonly path: string;
  readonly hasReading: boolean;
  readonly failure: ConnectionFailure | null;
}

function integrationAnswer({
  key,
  name,
  secretName,
  path,
  hasReading,
  failure,
}: ConnectedIntegration): AlertAnswer {
  const asked = { condition: "integration-not-working", subject: key } as const;

  if (failure === null) {
    return hasReading ? clear(asked) : unknown(asked);
  }

  switch (failure.reason) {
    case "TokenRejected":
      return holding(asked, {
        title: `${name} refused the ${secretName}`,
        detail: "What it shows may be out of date",
        fixPath: path,
        machineId: null,
      });
    case "Unavailable":
      return holding(asked, {
        after: longestOutage,
        title: `${name} isn't working`,
        detail: "Reads have kept failing for over an hour",
        fixPath: path,
        machineId: null,
      });
    case "RateLimited":
      return unknown(asked);

    default: {
      const _exhaustive: never = failure.reason;

      return _exhaustive;
    }
  }
}

export interface ConnectedGithub {
  readonly connections: ReadonlyArray<Pick<GithubConnection, "owner" | "token">>;
  readonly readings: Pick<
    GithubReadings,
    "accounts" | "checkedAt" | "failure" | "misses" | "rejected" | "tokenExpiries"
  >;
}

const githubPath = "/settings/github";

function githubAnswers(
  { connections, readings }: ConnectedGithub,
  now: DateTime.Utc,
): ReadonlyArray<AlertAnswer> {
  if (connections.length === 0) {
    return [];
  }

  const { accounts, checkedAt, failure, misses, rejected, tokenExpiries } = readings;
  const isRejected = (token: string) => rejected.some((each) => sameSecret(each.token, token));
  const shown = { fixPath: githubPath, machineId: null };

  const service = integrationAnswer({
    key: "github",
    name: "GitHub",
    secretName: "token",
    path: githubPath,
    hasReading: checkedAt !== null && !misses?.size,
    failure,
  });

  const tokenAnswer = (owner: GithubOwner, token: string): AlertAnswer => {
    const asked = { condition: "integration-not-working", subject: `github/${owner}` } as const;

    if (isRejected(token)) {
      return holding(asked, {
        ...shown,
        title: `GitHub refused the token for ${owner}`,
        detail: "Pull requests may be out of date",
      });
    }

    return accounts?.has(token) ? clear(asked) : unknown(asked);
  };

  const expiryAnswer = (owner: GithubOwner, token: string): AlertAnswer => {
    const asked = { condition: "github-token-expires-soon", subject: owner } as const;
    const known = tokenExpiries.find((expiry) => sameSecret(expiry.token, token));

    if (isRejected(token)) {
      return clear(asked);
    }

    if (known === undefined) {
      return unknown(asked);
    }

    const { expiresAt } = known;

    if (expiresAt === null || !expiresSoon(expiresAt, now)) {
      return clear(asked);
    }

    const expired = DateTime.isLessThanOrEqualTo(expiresAt, now);

    return holding(asked, {
      ...shown,
      title: `GitHub token for ${owner} ${expired ? "expired" : "expires soon"}`,
      detail: `${expired ? "Expired" : "Expires"} ${describeDay(expiresAt)}`,
    });
  };

  return [
    service,
    ...connections.flatMap(({ owner, token }) => [
      tokenAnswer(owner, token),
      expiryAnswer(owner, token),
    ]),
  ];
}

export const integrationAnswers = (
  integrations: ReadonlyArray<ConnectedIntegration>,
  github: ConnectedGithub,
  now: DateTime.Utc,
) => [...integrations.map(integrationAnswer), ...githubAnswers(github, now)];
