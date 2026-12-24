import { Context, Layer, SubscriptionRef } from "effect";

import type { DateTime } from "effect";

import type { PullRequestReading } from "@fleetfrog/protocol/domain/github";
import type { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";

import type { GithubFailure } from "./githubFailure.ts";

interface Readings {
  readonly pullRequests: ReadonlyMap<RepositoryKey, PullRequestReading>;
  readonly checkedAt: DateTime.Utc | null;
  readonly failure: GithubFailure | null;
  readonly unreadable: ReadonlyArray<string>;
  readonly skipped: number;
}

export const nothingRead: Readings = {
  pullRequests: new Map(),
  checkedAt: null,
  failure: null,
  unreadable: [],
  skipped: 0,
};

export class GithubReadings extends Context.Service<
  GithubReadings,
  SubscriptionRef.SubscriptionRef<Readings>
>()("fleetfrog/GithubReadings") {
  static readonly layer = Layer.effect(this)(SubscriptionRef.make(nothingRead));
}
