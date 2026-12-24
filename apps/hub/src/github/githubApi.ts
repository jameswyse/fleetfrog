import { Array, DateTime, Duration, Effect, Predicate, Redacted, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import { Count } from "@fleetfrog/protocol/domain/count";

import { rateLimited, tokenRejected, unavailable } from "./githubFailure.ts";

import type { Headers } from "effect/http";

import type { PullRequest } from "@fleetfrog/protocol/domain/checkout";

const endpoint = "https://api.github.com/graphql";

export const repositoriesPerRequest = 20;

export interface GithubRepository {
  readonly owner: string;
  readonly name: string;
}

export type RepositoryAnswer =
  | { readonly _tag: "Read"; readonly pullRequests: ReadonlyArray<PullRequest> }
  | { readonly _tag: "Unreadable" }
  | { readonly _tag: "NotTheirs" };

const Repository = Schema.Struct({
  isPrivate: Schema.Boolean,
  viewerPermission: Schema.NullOr(Schema.String),
  pullRequests: Schema.Struct({
    nodes: Schema.Array(
      Schema.NullOr(
        Schema.Struct({
          number: Count,
          title: Schema.String,
          url: Schema.String,
          headRefName: Schema.String,
          isDraft: Schema.Boolean,
          isCrossRepository: Schema.Boolean,
          headRepositoryOwner: Schema.NullOr(Schema.Struct({ login: Schema.String })),
        }),
      ),
    ),
  }),
});
type Repository = typeof Repository.Type;

const openPullRequests = `fragment Open on Repository {
  isPrivate
  viewerPermission
  pullRequests(states: OPEN, first: 100, orderBy: { field: UPDATED_AT, direction: DESC }) {
    nodes {
      number title url headRefName isDraft isCrossRepository
      headRepositoryOwner { login }
    }
  }
}`;

const waitAskedFor = Effect.fnUntraced(function* (headers: Headers.Headers) {
  const now = yield* DateTime.now;
  const retryAfter = Number(headers["retry-after"]);

  if (retryAfter > 0) {
    return Duration.seconds(retryAfter);
  }

  const reset = Number(headers["x-ratelimit-reset"]) * 1000;

  return headers["x-ratelimit-remaining"] === "0" && reset > 0
    ? Duration.millis(Math.max(reset - now.epochMilliseconds, 0))
    : null;
});

const ask = Effect.fn("GithubApi.ask")(
  function* <Data extends Schema.Constraint>(
    token: string,
    body: { readonly query: string; readonly variables: Readonly<Record<string, string>> },
    data: Data,
  ) {
    const response = yield* HttpClientRequest.post(endpoint).pipe(
      HttpClientRequest.bearerToken(Redacted.make(token)),
      HttpClientRequest.acceptJson,
      HttpClientRequest.setHeader("user-agent", "FleetFrog"),
      HttpClientRequest.bodyJsonUnsafe(body),
      HttpClient.execute,
      Effect.mapError(() => unavailable("The hub couldn't reach GitHub.")),
    );

    if (response.status === 401) {
      return yield* tokenRejected;
    }

    const answered =
      response.status === 200
        ? (yield* HttpClientResponse.schemaBodyJson(
            Schema.Struct({ data: Schema.optionalKey(Schema.NullOr(data)) }),
          )(response).pipe(
            Effect.mapError(() => unavailable("GitHub's answer wasn't one the hub understands.")),
          )).data
        : null;

    if (answered !== undefined && answered !== null) {
      return answered;
    }

    const wait = yield* waitAskedFor(response.headers);

    return yield* wait === null
      ? unavailable(`GitHub couldn't answer (status ${response.status}).`)
      : rateLimited(wait);
  },
  Effect.timeoutOrElse({
    duration: "20 seconds",
    orElse: () => Effect.fail(unavailable("GitHub took too long to answer.")),
  }),
  Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
  Effect.provideService(HttpClient.TracerPropagationEnabled, false),
  Effect.provide(FetchHttpClient.layer),
);

export const readLogin = (token: string) =>
  ask(
    token,
    { query: "query { viewer { login } }", variables: {} },
    Schema.Struct({ viewer: Schema.Struct({ login: Schema.String }) }),
  ).pipe(Effect.map(({ viewer }) => viewer.login));

const isTheirs = ({ isPrivate, viewerPermission }: Repository) =>
  isPrivate || (viewerPermission !== null && viewerPermission !== "READ");

function answerFor(repository: Repository | null | undefined): RepositoryAnswer {
  if (repository === null || repository === undefined) {
    return { _tag: "Unreadable" };
  }

  if (!isTheirs(repository)) {
    return { _tag: "NotTheirs" };
  }

  return {
    _tag: "Read",
    pullRequests: repository.pullRequests.nodes
      .filter(Predicate.isNotNull)
      .map(({ isCrossRepository, headRepositoryOwner, headRefName, isDraft, ...pull }) => ({
        ...pull,
        draft: isDraft,
        branch: isCrossRepository
          ? `${headRepositoryOwner?.login ?? "ghost"}:${headRefName}`
          : headRefName,
      })),
  };
}

export const readPullRequests = Effect.fnUntraced(function* <R extends GithubRepository>(
  token: string,
  repositories: ReadonlyArray<R>,
) {
  const parameters = repositories.map(
    (_, index) => `$owner${index}: String!, $name${index}: String!`,
  );

  const selections = repositories.map(
    (_, index) =>
      `repository${index}: repository(owner: $owner${index}, name: $name${index}) { ...Open }`,
  );

  const answered = yield* ask(
    token,
    {
      query: `query(${parameters.join(", ")}) { ${selections.join(" ")} } ${openPullRequests}`,
      variables: Object.fromEntries(
        repositories.flatMap(({ owner, name }, index) => [
          [`owner${index}`, owner],
          [`name${index}`, name],
        ]),
      ),
    },
    Schema.Record(Schema.String, Schema.NullOr(Repository)),
  );

  return Array.map(repositories, (repository, index) => ({
    repository,
    answer: answerFor(answered[`repository${index}`]),
  }));
});
