import { Array, DateTime, Duration, Effect, Result, Stream, SubscriptionRef } from "effect";

import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { DashboardPresence } from "../dashboard/dashboardPresence.ts";
import { outliveFailures } from "../persistence/repeatInBackground.ts";
import { PollingStore } from "../settings/pollingStore.ts";
import { readPullRequests, repositoriesPerRequest } from "./githubApi.ts";
import { GithubReadings, nothingRead } from "./githubReadings.ts";
import { GithubStore } from "./githubStore.ts";

import type { PullRequestReading } from "@fleetfrog/protocol/domain/github";
import type {
  RepositoryIdentity,
  RepositoryKey,
} from "@fleetfrog/protocol/domain/repositoryIdentity";

import type { GithubFailure } from "./githubFailure.ts";

const shortestInterval = Duration.minutes(1);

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

  const [owner, name, ...rest] = identity.path.split("/");

  return owner && name && rest.length === 0 ? [{ key, owner, name }] : [];
}

const readEveryRepository = Effect.fn("GitHub.readEveryRepository")(function* (token: string) {
  const readings = yield* GithubReadings;
  const { repositories } = yield* FleetFeed.use(({ current }) => current);
  const known = repositories.flatMap(onGithub);
  const { pullRequests: earlier } = yield* SubscriptionRef.get(readings);

  const read = new Map<RepositoryKey, PullRequestReading>(
    known.flatMap(({ key }) => {
      const reading = earlier.get(key);

      return reading === undefined ? [] : [[key, reading]];
    }),
  );

  const unreadable: Array<string> = [];
  let skipped = 0;
  let failure: GithubFailure | null = null;

  for (const batch of Array.chunksOf(known, repositoriesPerRequest)) {
    const outcome = yield* Effect.result(readPullRequests(token, batch));

    if (Result.isFailure(outcome)) {
      failure = outcome.failure;

      if (failure.reason === "Unavailable") {
        continue;
      }

      break;
    }

    const readAt = yield* DateTime.now;

    for (const { repository, answer } of outcome.success) {
      const { key, owner, name } = repository;

      if (answer._tag === "Read") {
        read.set(key, { key, pullRequests: answer.pullRequests, readAt });
      } else if (answer._tag === "NotTheirs") {
        read.delete(key);
        skipped += 1;
      } else {
        unreadable.push(`${owner}/${name}`);
      }
    }
  }

  const now = yield* DateTime.now;

  yield* SubscriptionRef.update(readings, (last) =>
    failure === null
      ? { pullRequests: read, checkedAt: now, failure, unreadable, skipped }
      : { ...last, pullRequests: read, failure },
  );
});

export const keepReadingGithub = Effect.gen(function* () {
  const store = yield* GithubStore;
  const readings = yield* GithubReadings;
  const presence = yield* DashboardPresence;
  const polling = yield* PollingStore;

  const dashboardOpen = SubscriptionRef.changes(presence.watchers).pipe(
    Stream.filter((watchers) => watchers > 0),
    Stream.runHead,
  );

  const follow = (token: string) =>
    Effect.gen(function* () {
      yield* dashboardOpen;
      yield* outliveFailures(readEveryRepository(token), "Reading pull requests from GitHub");

      const { githubSeconds } = yield* SubscriptionRef.get(polling.settings);
      const { failure } = yield* SubscriptionRef.get(readings);

      yield* Effect.sleep(
        Array.reduce(
          [Duration.seconds(githubSeconds), failure?.wait ?? Duration.zero],
          shortestInterval,
          Duration.max,
        ),
      );
    }).pipe(Effect.forever);

  const untilReconnected = Effect.gen(function* () {
    const connection = yield* SubscriptionRef.get(store.connection);
    yield* SubscriptionRef.set(readings, nothingRead);

    yield* Effect.raceFirst(
      connection === null ? Effect.never : follow(connection.token),
      SubscriptionRef.changes(store.connection).pipe(
        Stream.filter((latest) => latest !== connection),
        Stream.runHead,
      ),
    );
  });

  return yield* Effect.forever(untilReconnected);
});
