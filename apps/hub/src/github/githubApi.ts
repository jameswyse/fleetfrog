import { Array, DateTime, Duration, Effect, Option, Predicate, Schema } from "effect";
import { HttpClientRequest, HttpClientResponse } from "effect/http";

import { Count } from "@fleetfrog/protocol/domain/count";

import { callService, giveUpAfter20Seconds } from "../connections/callService.ts";
import { rateLimited, tokenRejected, unavailable } from "../connections/connectionFailure.ts";

import type { PullRequestReading } from "@fleetfrog/protocol/domain/github";

const endpoint = "https://api.github.com/graphql";

export const refusedToken = tokenRejected(
  "GitHub doesn't accept this token. It may be incomplete, expired or deleted, so create a new one.",
);

export const repositoriesPerRequest = 20;
const keptForOtherTools = 0.2;

export interface GithubRepository {
  readonly owner: string;
  readonly name: string;
}

export type RepositoryAnswer = Pick<PullRequestReading, "pullRequests" | "onlyOwn">;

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
          viewerDidAuthor: Schema.Boolean,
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
      number title url headRefName isDraft isCrossRepository viewerDidAuthor
      headRepositoryOwner { login }
    }
  }
}`;

export const waitAskedFor = Effect.fnUntraced(function* ({
  status,
  headers,
}: HttpClientResponse.HttpClientResponse) {
  const now = yield* DateTime.now;
  const retryAfter = Number(headers["retry-after"]);

  if (retryAfter > 0) {
    return Duration.seconds(retryAfter);
  }

  const reset = Number(headers["x-ratelimit-reset"]) * 1000;

  if (headers["x-ratelimit-remaining"] === "0" && reset > 0) {
    return Duration.millis(Math.max(reset - now.epochMilliseconds, 0));
  }

  return status < 500 && status !== 408 ? Duration.minutes(1) : null;
});

export function isNearLimit({ headers }: HttpClientResponse.HttpClientResponse) {
  const limit = Number(headers["x-ratelimit-limit"]);

  return Number(headers["x-ratelimit-remaining"]) < limit * keptForOtherTools;
}

export const ask = Effect.fn("GithubApi.ask")(function* <Data extends Schema.Constraint>(
  token: string,
  body: { readonly query: string; readonly variables: Readonly<Record<string, string>> },
  data: Data,
) {
  const response = yield* callService(
    "GitHub",
    token,
    HttpClientRequest.post(endpoint).pipe(HttpClientRequest.bodyJsonUnsafe(body)),
  );

  if (response.status === 401) {
    return yield* refusedToken;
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
    return { answered, nearLimit: isNearLimit(response) };
  }

  const wait = yield* waitAskedFor(response);

  return yield* wait === null
    ? unavailable(`GitHub couldn't answer (status ${response.status}).`)
    : rateLimited("GitHub", wait);
}, giveUpAfter20Seconds("GitHub"));

export const readLogin = (token: string) =>
  ask(
    token,
    { query: "query { viewer { login } }", variables: {} },
    Schema.Struct({ viewer: Schema.Struct({ login: Schema.String }) }),
  ).pipe(Effect.map(({ answered }) => answered.viewer.login));

export const readTokenExpiry = Effect.fn("GithubApi.readTokenExpiry")(function* (token: string) {
  const { status, headers } = yield* callService(
    "GitHub",
    token,
    HttpClientRequest.get("https://api.github.com/rate_limit"),
  );

  if (status !== 200) {
    return yield* unavailable(`GitHub couldn't answer (status ${status}).`);
  }

  return Option.fromUndefinedOr(headers["github-authentication-token-expiration"]).pipe(
    Option.flatMap(DateTime.make),
    Option.map(DateTime.toUtc),
    Option.getOrNull,
  );
}, giveUpAfter20Seconds("GitHub"));

function answerFor({ isPrivate, viewerPermission, pullRequests }: Repository): RepositoryAnswer {
  const onlyOwn = !isPrivate && (viewerPermission === null || viewerPermission === "READ");

  return {
    onlyOwn,
    pullRequests: pullRequests.nodes
      .filter(Predicate.isNotNull)
      .filter(({ viewerDidAuthor }) => viewerDidAuthor || !onlyOwn)
      .map(
        ({ number, title, url, headRefName, headRepositoryOwner, isDraft, isCrossRepository }) => ({
          number,
          title,
          url,
          draft: isDraft,
          branch: isCrossRepository
            ? `${headRepositoryOwner?.login ?? "ghost"}:${headRefName}`
            : headRefName,
        }),
      ),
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

  const { answered, nearLimit } = yield* ask(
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

  const answers = Array.map(repositories, (repository, index) => {
    const answer = answered[`repository${index}`];

    return Predicate.isNullish(answer)
      ? { repository, answer: null, isPrivate: false }
      : { repository, answer: answerFor(answer), isPrivate: answer.isPrivate };
  });

  return { answers, nearLimit };
});
