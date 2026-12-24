import { Array, DateTime, Duration, Effect, Result, SubscriptionRef } from "effect";

import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { followConnection } from "../connections/followConnection.ts";
import { PollingStore } from "../settings/pollingStore.ts";
import { readPullRequests, repositoriesPerRequest } from "./githubApi.ts";
import { GithubReadings, nothingRead } from "./githubReadings.ts";
import { GithubStore } from "./githubStore.ts";

import type { PullRequestReading } from "@fleetfrog/protocol/domain/github";
import type {
  RepositoryIdentity,
  RepositoryKey,
} from "@fleetfrog/protocol/domain/repositoryIdentity";

import type { ConnectionFailure } from "../connections/connectionFailure.ts";

function onGithub({
  key,
  identity,
}: {
  readonly key: RepositoryKey;
  readonly identity: RepositoryIdentity;
}) {
  if (identity._tag !== "Remote" || identity.host !== "github.com") {
    return [];
  }

  const { path } = identity;
  const [owner, name, ...rest] = path.split("/");

  return owner && name && rest.length === 0 ? [{ key, path, owner, name }] : [];
}

const readEveryRepository = Effect.fn("GitHub.readEveryRepository")(function* (token: string) {
  const readings = yield* GithubReadings;
  const { repositories } = yield* FleetFeed.use(({ current }) => current("admin"));
  const known = repositories.flatMap(onGithub);
  const earlier = yield* SubscriptionRef.get(readings);
  const read = new Map<RepositoryKey, PullRequestReading>();
  const unreadable = new Set<string>();
  let { checkedAt } = earlier;
  let failure: ConnectionFailure | null = null;

  for (const { key, path } of known) {
    const reading = earlier.pullRequests.get(key);

    if (reading !== undefined) {
      read.set(key, reading);
    }

    if (earlier.unreadable.has(path)) {
      unreadable.add(path);
    }
  }

  for (const batch of Array.chunksOf(known, repositoriesPerRequest)) {
    const outcome = yield* Effect.result(readPullRequests(token, batch));

    if (Result.isFailure(outcome)) {
      failure = outcome.failure;

      if (failure.reason === "Unavailable") {
        continue;
      }

      break;
    }

    checkedAt = yield* DateTime.now;

    for (const {
      repository: { key, path },
      answer,
    } of outcome.success) {
      if (answer === null) {
        unreadable.add(path);
      } else {
        unreadable.delete(path);
        read.set(key, { key, ...answer, readAt: checkedAt });
      }
    }
  }

  yield* SubscriptionRef.set(readings, {
    pullRequests: read,
    checkedAt: failure === null ? yield* DateTime.now : checkedAt,
    failure,
    unreadable,
  });
});

export const keepReadingGithub = Effect.gen(function* () {
  const { connection } = yield* GithubStore;
  const readings = yield* GithubReadings;
  const { settings } = yield* PollingStore;

  return yield* followConnection({
    connection,
    readings,
    nothingRead,
    read: ({ token }) => readEveryRepository(token),
    interval: SubscriptionRef.get(settings).pipe(
      Effect.map(({ githubSeconds }) => Duration.seconds(githubSeconds)),
    ),
    task: "Reading pull requests from GitHub",
  });
});
