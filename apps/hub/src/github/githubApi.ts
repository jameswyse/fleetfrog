import { Array, DateTime, Duration, Effect, Option, Predicate, Result, Schema } from "effect";
import { HttpClientRequest, HttpClientResponse } from "effect/http";

import { Count } from "@fleetfrog/protocol/domain/count";
import { GithubPath } from "@fleetfrog/protocol/domain/github";

import { callService, giveUpAfter20Seconds } from "../connections/callService.ts";
import { rateLimited, tokenRejected, unavailable } from "../connections/connectionFailure.ts";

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

const PageInfo = Schema.Struct({ hasNextPage: Schema.Boolean });
const Account = Schema.Struct({ id: Schema.String, login: Schema.String });
const Reviewer = Schema.Struct({ id: Schema.optionalKey(Schema.String) });

const ReviewRequests = Schema.Struct({
  pageInfo: PageInfo,
  nodes: Schema.Array(Schema.NullOr(Schema.Struct({ requestedReviewer: Schema.NullOr(Reviewer) }))),
});

const Commits = Schema.Struct({
  nodes: Schema.NullOr(
    Schema.Array(
      Schema.NullOr(
        Schema.Struct({
          commit: Schema.Struct({
            oid: Schema.String,
            statusCheckRollup: Schema.NullOr(Schema.Struct({ state: Schema.String })),
          }),
        }),
      ),
    ),
  ),
});

const Address = Schema.Struct({ nameWithOwner: GithubPath });

const Repository = Schema.Struct({
  ...Address.fields,
  isPrivate: Schema.Boolean,
  viewerPermission: Schema.NullOr(Schema.String),
  pullRequests: Schema.Struct({
    pageInfo: PageInfo,
    nodes: Schema.Array(
      Schema.NullOr(
        Schema.Struct({
          author: Schema.NullOr(
            Schema.Struct({ login: Schema.String, id: Schema.optionalKey(Schema.String) }),
          ),
          headRepository: Schema.NullOr(Schema.Struct({ nameWithOwner: Schema.String })),
          headRefOid: Schema.String,
          reviewRequests: Schema.NullOr(ReviewRequests),
          commits: Schema.NullOr(Commits),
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
  nameWithOwner
  isPrivate
  viewerPermission
  pullRequests(states: OPEN, first: 100, orderBy: { field: UPDATED_AT, direction: DESC }) {
    pageInfo { hasNextPage }
    nodes {
      author { login ... on User { id } }
      headRepository { nameWithOwner }
      headRefOid
      reviewRequests(first: 20) {
        pageInfo { hasNextPage }
        nodes { requestedReviewer { ... on User { id } } }
      }
      commits(last: 1) { nodes { commit { oid statusCheckRollup { state } } } }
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

export const deniedAccess = Effect.fnUntraced(function* (
  response: HttpClientResponse.HttpClientResponse,
) {
  if (
    response.status !== 403 ||
    response.headers["retry-after"] ||
    response.headers["x-ratelimit-remaining"] === "0"
  ) {
    return false;
  }

  const body = yield* Effect.result(response.text.pipe(Effect.timeout("2 seconds")));

  return !(Result.isSuccess(body) && /secondary rate limit/i.test(body.success));
});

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

  if (yield* deniedAccess(response)) {
    return yield* unavailable("GitHub denied access. Check the token's permissions.");
  }

  const envelope =
    response.status === 200
      ? yield* HttpClientResponse.schemaBodyJson(
          Schema.Struct({
            data: Schema.optionalKey(Schema.NullOr(data)),
            errors: Schema.optionalKey(
              Schema.Array(
                Schema.Struct({
                  type: Schema.optionalKey(Schema.String),
                  message: Schema.optionalKey(Schema.String),
                  path: Schema.optionalKey(Schema.Array(Schema.Union([Schema.String, Schema.Int]))),
                }),
              ),
            ),
          }),
        )(response).pipe(
          Effect.mapError(() => unavailable("GitHub's answer wasn't one the hub understands.")),
        )
      : null;

  const answered = envelope?.data;
  const errors = envelope?.errors ?? [];

  if (
    errors.some(
      (error) => error.type === "RATE_LIMITED" || /secondary rate limit/i.test(error.message ?? ""),
    )
  ) {
    return yield* rateLimited("GitHub", (yield* waitAskedFor(response)) ?? Duration.minutes(1));
  }

  if (answered !== undefined && answered !== null) {
    return { answered, errors, nearLimit: isNearLimit(response) };
  }

  if (
    response.status === 429 ||
    response.status === 403 ||
    response.headers["retry-after"] ||
    response.headers["x-ratelimit-remaining"] === "0"
  ) {
    return yield* rateLimited("GitHub", (yield* waitAskedFor(response)) ?? Duration.minutes(1));
  }

  return yield* unavailable(
    errors.some((error) => error.type === "FORBIDDEN")
      ? "GitHub denied access. Check the token's permissions."
      : `GitHub couldn't answer (status ${response.status}).`,
  );
}, giveUpAfter20Seconds("GitHub"));

export const readAccount = (token: string) =>
  ask(
    token,
    { query: "query { viewer { id login } }", variables: {} },
    Schema.Struct({ viewer: Account }),
  ).pipe(Effect.map(({ answered }) => answered.viewer));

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

function answerFor(
  { isPrivate, viewerPermission, pullRequests }: Repository,
  incomplete: boolean,
  partial: boolean,
) {
  const onlyOwn = !isPrivate && (viewerPermission === null || viewerPermission === "READ");

  const visible = pullRequests.nodes.filter(Predicate.isNotNull);

  const rows = visible.map(
    ({ number, title, url, headRefName, headRepositoryOwner, isDraft, isCrossRepository }) => ({
      number,
      title,
      url,
      draft: isDraft,
      branch: isCrossRepository
        ? `${headRepositoryOwner?.login ?? "ghost"}:${headRefName}`
        : headRefName,
    }),
  );

  return {
    onlyOwn,
    pullRequests: onlyOwn ? rows.filter((_, index) => visible[index]?.viewerDidAuthor) : rows,
    details: {
      incomplete,
      restricted: onlyOwn ? rows.filter((_, index) => !visible[index]?.viewerDidAuthor) : [],
      partial:
        partial ||
        pullRequests.pageInfo.hasNextPage ||
        pullRequests.nodes.includes(null) ||
        visible.some(
          ({ reviewRequests }) =>
            !reviewRequests ||
            reviewRequests.pageInfo.hasNextPage ||
            reviewRequests.nodes.includes(null),
        ),
      byNumber: new Map(
        visible.map(
          ({
            number,
            author,
            headRepository,
            headRefName,
            headRefOid,
            reviewRequests,
            commits,
          }) => {
            const commit = commits?.nodes?.[0]?.commit;

            return [
              number,
              {
                author: author?.login ?? null,
                authorId: author?.id,
                reviewers:
                  reviewRequests?.nodes.flatMap((node) => node?.requestedReviewer?.id ?? []) ?? [],
                path: headRepository?.nameWithOwner.toLowerCase(),
                branch: headRefName,
                sha: headRefOid,
                checks:
                  commit?.oid === headRefOid ? (commit.statusCheckRollup?.state ?? null) : null,
              },
            ];
          },
        ),
      ),
    },
  };
}

export type PullRequestDetails = ReturnType<typeof answerFor>["details"];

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

  const { answered, errors, nearLimit } = yield* ask(
    token,
    {
      query: repositories.length
        ? `query(${parameters.join(", ")}) { viewer { id login } ${selections.join(" ")} } ${openPullRequests}`
        : "query { viewer { id login } }",
      variables: Object.fromEntries(
        repositories.flatMap(({ owner, name }, index) => [
          [`owner${index}`, owner],
          [`name${index}`, name],
        ]),
      ),
    },
    Schema.Record(Schema.String, Schema.Unknown),
  );

  const answers = Array.map(repositories, (repository, index) => {
    const alias = `repository${index}`;
    const address = Option.getOrUndefined(Schema.decodeUnknownOption(Address)(answered[alias]));

    if (
      address &&
      address.nameWithOwner.split("/")[0]?.toLowerCase() !== repository.owner.toLowerCase()
    ) {
      return {
        repository,
        transferred: true,
        nameWithOwner: undefined,
        answer: null,
        isPrivate: false,
      };
    }

    const answer = Option.getOrNull(Schema.decodeUnknownOption(Repository)(answered[alias]));
    const failures = errors.filter(({ path }) => !path || path[0] === alias);
    const incomplete = failures.some(({ path }) => !path?.includes("commits"));

    return {
      repository,
      transferred: false,
      nameWithOwner: address?.nameWithOwner,
      answer: answer && answerFor(answer, incomplete, failures.length > 0),
      isPrivate: answer?.isPrivate ?? false,
    };
  });

  const viewer = Option.getOrNull(Schema.decodeUnknownOption(Account)(answered.viewer));

  return { answers, nearLimit, viewer };
});
