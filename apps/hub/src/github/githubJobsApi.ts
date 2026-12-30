import { Duration, Effect, Schema } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import { Count } from "@fleetfrog/protocol/domain/count";

import { callService, giveUpAfter20Seconds } from "../connections/callService.ts";
import { rateLimited, unavailable } from "../connections/connectionFailure.ts";
import { ask, deniedAccess, isNearLimit, refusedToken, waitAskedFor } from "./githubApi.ts";

const RepositoryPage = Schema.Struct({
  nodes: Schema.Array(
    Schema.Struct({
      name: Schema.NonEmptyString,
      pushedAt: Schema.NullOr(Schema.DateTimeUtcFromString),
    }),
  ),
  pageInfo: Schema.Struct({ hasNextPage: Schema.Boolean, endCursor: Schema.NullOr(Schema.String) }),
});

export type JobRepository = (typeof RepositoryPage.Type.nodes)[number];

export const readRepositories = (token: string, owner: string, after: string | null) =>
  ask(
    token,
    {
      query: `query($owner: String!${after ? ", $after: String!" : ""}) {
      repositoryOwner(login: $owner) {
        repositories(first: 100, ownerAffiliations: [OWNER], orderBy: {field: PUSHED_AT, direction: DESC}${after ? ", after: $after" : ""}) {
          nodes { name pushedAt }
          pageInfo { hasNextPage endCursor }
        }
      }
    }`,
      variables: after ? { owner, after } : { owner },
    },
    Schema.Struct({
      repositoryOwner: Schema.NullOr(Schema.Struct({ repositories: RepositoryPage })),
    }),
  );

const Runs = Schema.Struct({
  workflow_runs: Schema.Array(
    Schema.Struct({
      id: Count,
      name: Schema.NullOr(Schema.String),
      head_branch: Schema.NullOr(Schema.String),
      repository: Schema.Struct({ private: Schema.Boolean }),
    }),
  ),
});
export type Runs = typeof Runs.Type;

const Jobs = Schema.Struct({
  total_count: Count,
  jobs: Schema.Array(
    Schema.Struct({
      id: Count,
      name: Schema.String,
      status: Schema.String,
      started_at: Schema.NullOr(Schema.DateTimeUtcFromString),
      runner_name: Schema.NullOr(Schema.String),
      runner_group_name: Schema.NullOr(Schema.String),
      labels: Schema.Array(Schema.String),
    }),
  ),
});
export type Jobs = typeof Jobs.Type;

export interface Page<A> {
  readonly etag: string | undefined;
  readonly value: A;
}

const getPage = Effect.fn("GithubJobs.getPage")(function* <S extends Schema.Constraint>(
  token: string,
  path: string,
  schema: S,
  previous: Page<S["Type"]> | undefined,
) {
  const request = HttpClientRequest.get(`https://api.github.com/repos/${path}`);

  const response = yield* callService(
    "GitHub",
    token,
    previous?.etag ? HttpClientRequest.setHeader(request, "if-none-match", previous.etag) : request,
  ).pipe(
    Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
    giveUpAfter20Seconds("GitHub"),
  );

  const nearLimit = isNearLimit(response);

  if (response.status === 304 && previous) {
    return { page: previous, nearLimit };
  }

  if (response.status === 200 && !nearLimit) {
    const value = yield* HttpClientResponse.schemaBodyJson(schema)(response).pipe(
      Effect.mapError(() => unavailable("GitHub returned an unreadable job report.")),
      giveUpAfter20Seconds("GitHub"),
    );

    return { page: { value, etag: response.headers.etag }, nearLimit };
  }

  if (
    response.status === 429 ||
    response.headers["x-ratelimit-remaining"] === "0" ||
    response.headers["retry-after"]
  ) {
    return yield* rateLimited("GitHub", (yield* waitAskedFor(response)) ?? Duration.minutes(1));
  }

  if (response.status === 401) {
    return yield* refusedToken;
  }

  if (response.status !== 403 && response.status !== 404) {
    if (nearLimit) {
      return yield* rateLimited("GitHub", Duration.minutes(5));
    }

    return yield* unavailable("GitHub couldn't return the job report.");
  }

  const denial = yield* deniedAccess(response);

  if (response.status === 403 && !denial) {
    return yield* rateLimited("GitHub", Duration.minutes(5));
  }

  return { page: undefined, nearLimit, needsAccess: denial === "permission" };
});

const WorkflowRuns = Schema.Struct({
  total_count: Count,
  workflow_runs: Schema.Array(
    Schema.Struct({
      event: Schema.NonEmptyString,
      workflow_id: Count,
      run_number: Count,
      run_attempt: Count,
      head_sha: Schema.NonEmptyString,
      status: Schema.String,
      conclusion: Schema.NullOr(Schema.String),
    }),
  ),
});
export type WorkflowRuns = typeof WorkflowRuns.Type;

export const readWorkflowRuns = (
  token: string,
  path: string,
  head: string | undefined,
  previous?: Page<WorkflowRuns>,
) =>
  getPage(
    token,
    `${path}/actions/runs?per_page=100${head ? "&head_sha=" + encodeURIComponent(head) : ""}`,
    WorkflowRuns,
    previous,
  );

export const readRuns = (token: string, path: string, previous?: Page<Runs>) =>
  getPage(token, `${path}/actions/runs?status=in_progress&per_page=100`, Runs, previous);

export const readJobs = (
  token: string,
  path: string,
  run: number,
  page: number,
  previous?: Page<Jobs>,
) => getPage(token, `${path}/actions/runs/${run}/jobs?per_page=100&page=${page}`, Jobs, previous);
