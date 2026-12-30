import {
  DateTime,
  Duration,
  Effect,
  Option,
  Predicate,
  Result,
  Schedule,
  Schema,
  SubscriptionRef,
} from "effect";
import { HttpClientRequest, HttpClientResponse } from "effect/http";

import { Count } from "@fleetfrog/protocol/domain/count";
import { GithubPath, githubUsernameProblem } from "@fleetfrog/protocol/domain/github";

import { askService, callService, giveUpAfter20Seconds } from "../connections/callService.ts";
import { rateLimited, tokenRejected, unavailable } from "../connections/connectionFailure.ts";
import { GithubStore } from "./githubStore.ts";

import type { UserId } from "@fleetfrog/protocol/domain/user";

import type { ConnectionFailure } from "../connections/connectionFailure.ts";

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

const Reviewer = Schema.Struct({
  id: Schema.optionalKey(Schema.String),
  login: Schema.optionalKey(Schema.String),
  combinedSlug: Schema.optionalKey(Schema.String),
});

const ReviewRequests = Schema.Struct({
  pageInfo: PageInfo,
  nodes: Schema.NullOr(
    Schema.Array(Schema.NullOr(Schema.Struct({ requestedReviewer: Schema.NullOr(Reviewer) }))),
  ),
});

const Reviews = Schema.Struct({
  pageInfo: PageInfo,
  nodes: Schema.NullOr(
    Schema.Array(
      Schema.NullOr(
        Schema.Struct({
          state: Schema.String,
          author: Schema.NullOr(Schema.Struct({ login: Schema.String })),
        }),
      ),
    ),
  ),
});

function reviewerSummary(
  requests: typeof ReviewRequests.Type | null,
  reviews: typeof Reviews.Type | null,
) {
  const approved = new Set<string>();
  const changesRequested = new Set<string>();
  const awaitingReview = new Set<string>();

  let partial =
    !requests?.nodes ||
    !reviews?.nodes ||
    requests.pageInfo.hasNextPage ||
    reviews.pageInfo.hasNextPage;

  for (const review of reviews?.nodes ?? []) {
    if (!review?.author) {
      partial = true;
    } else if (review.state === "APPROVED") {
      approved.add(review.author.login);
    } else if (review.state === "CHANGES_REQUESTED") {
      changesRequested.add(review.author.login);
    }
  }

  for (const request of requests?.nodes ?? []) {
    const reviewer = request?.requestedReviewer;
    const name = reviewer?.login ?? reviewer?.combinedSlug;

    if (!name) {
      partial = true;
      continue;
    }

    approved.delete(name);
    changesRequested.delete(name);
    awaitingReview.add(name);
  }

  return {
    approved: [...approved],
    changesRequested: [...changesRequested],
    awaitingReview: [...awaitingReview],
    partial,
  };
}

const Address = Schema.Struct({ nameWithOwner: GithubPath });

const Repository = Schema.Struct({
  ...Address.fields,
  id: Schema.optionalKey(Schema.String),
  isPrivate: Schema.Boolean,
  viewerPermission: Schema.NullOr(Schema.String),
  pullRequests: Schema.Struct({
    pageInfo: Schema.Struct({
      ...PageInfo.fields,
      endCursor: Schema.optionalKey(Schema.NullOr(Schema.String)),
    }),
    nodes: Schema.Array(
      Schema.NullOr(
        Schema.Struct({
          author: Schema.NullOr(
            Schema.Struct({ login: Schema.String, id: Schema.optionalKey(Schema.String) }),
          ),
          headRepository: Schema.NullOr(Schema.Struct({ nameWithOwner: Schema.String })),
          headRefOid: Schema.String,
          reviewRequests: Schema.NullOr(ReviewRequests),
          reviewDecision: Schema.optionalKey(Schema.NullOr(Schema.String)),
          mergeStateStatus: Schema.optionalKey(Schema.String),
          additions: Schema.optionalKey(Count),
          deletions: Schema.optionalKey(Count),
          createdAt: Schema.optionalKey(Schema.DateTimeUtcFromString),
          updatedAt: Schema.optionalKey(Schema.DateTimeUtcFromString),
          statusCheckRollup: Schema.NullOr(
            Schema.Struct({
              state: Schema.String,
              commit: Schema.NullOr(Schema.Struct({ oid: Schema.String })),
            }),
          ),
          latestOpinionatedReviews: Schema.NullOr(Reviews),
          totalCommentsCount: Schema.NullOr(Count),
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

const openPullRequests = `fragment OpenPull on PullRequest {
  author { login ... on User { id } }
  headRepository { nameWithOwner }
  headRefOid reviewDecision mergeStateStatus additions deletions createdAt updatedAt
  reviewRequests(first: 20) {
    pageInfo { hasNextPage }
    nodes { requestedReviewer {
      ... on User { id login }
      ... on Bot { login }
      ... on Mannequin { login }
      ... on Team { combinedSlug }
      ... on EnterpriseTeam { combinedSlug }
    } }
  }
  latestOpinionatedReviews(first: 20) {
    pageInfo { hasNextPage }
    nodes { state author { login } }
  }
  totalCommentsCount
  statusCheckRollup { state commit { oid } }
  number title url headRefName isDraft isCrossRepository viewerDidAuthor
  headRepositoryOwner { login }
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

  if (Result.isSuccess(body) && /secondary rate limit/i.test(body.success)) {
    return false;
  }

  return Result.isSuccess(body) &&
    /Resource not accessible by personal access token/i.test(body.success)
    ? "permission"
    : "denied";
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
    return yield* unavailable(
      "GitHub denied access. Check the token's permissions.",
      response.status,
    );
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
          Effect.mapError(() =>
            unavailable("GitHub's answer wasn't one the hub understands.", response.status),
          ),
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
    response.status,
  );
}, giveUpAfter20Seconds("GitHub"));

export const readAccount = (token: string) =>
  ask(
    token,
    { query: "query { viewer { id login } }", variables: {} },
    Schema.Struct({ viewer: Account }),
  ).pipe(Effect.map(({ answered }) => answered.viewer));

const GithubUser = Schema.Struct({
  node_id: Schema.NonEmptyString,
  login: Schema.NonEmptyString,
  type: Schema.String,
});

export const lookupGithubUser = Effect.fn("GithubApi.lookupGithubUser")(function* (
  userId: UserId,
  username: string,
) {
  const login = username.trim().replace(/^@/u, "");
  const problem = githubUsernameProblem(login);

  if (problem) {
    return yield* unavailable(problem);
  }

  const request = HttpClientRequest.get(`https://api.github.com/users/${login}`);
  let response = yield* askService("GitHub", request);

  if (response.status === 404 || response.status === 403 || response.status === 429) {
    const settings = yield* SubscriptionRef.get((yield* GithubStore).connection);

    for (const { token, verified } of settings?.connections ?? []) {
      if (verified?.user === userId) {
        const lookup = yield* callService("GitHub", token, request);

        if (lookup.status === 200) {
          response = lookup;
          break;
        }

        if (lookup.status === 404) {
          response = lookup;
        }
      }
    }
  }

  const missing = "GitHub couldn't find that user. Check the username.";

  if (response.status === 404) {
    return yield* unavailable(missing);
  }

  const retry = "GitHub couldn't check the username. Try again later.";

  if (response.status !== 200) {
    return yield* unavailable(retry);
  }

  const user = yield* HttpClientResponse.schemaBodyJson(GithubUser)(response).pipe(
    Effect.mapError(() => unavailable(retry)),
  );

  if (user.type !== "User" || user.login.toLowerCase() !== login.toLowerCase()) {
    return yield* unavailable(missing);
  }

  return { id: user.node_id, login: user.login };
}, giveUpAfter20Seconds("GitHub"));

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
  { id, isPrivate, viewerPermission, pullRequests }: Repository,
  incomplete: boolean,
  partial: boolean,
  failedChecks: ReadonlyMap<number, "denied" | "unverified">,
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
      ...(id && { repositoryId: id }),
      incomplete,
      restricted: onlyOwn ? rows.filter((_, index) => !visible[index]?.viewerDidAuthor) : [],
      partial:
        partial ||
        pullRequests.pageInfo.hasNextPage ||
        pullRequests.nodes.includes(null) ||
        visible.some(
          ({ reviewRequests }) =>
            !reviewRequests?.nodes ||
            reviewRequests.pageInfo.hasNextPage ||
            reviewRequests.nodes.includes(null),
        ),
      byNumber: new Map(
        visible.map(
          ({
            number,
            isDraft,
            author,
            headRepository,
            headRefName,
            headRefOid,
            reviewRequests,
            statusCheckRollup,
            latestOpinionatedReviews,
            totalCommentsCount,
            reviewDecision,
            mergeStateStatus,
            additions,
            deletions,
            createdAt,
            updatedAt,
          }) => {
            const checksVerified =
              !failedChecks.has(number) &&
              (statusCheckRollup === null || statusCheckRollup.commit?.oid === headRefOid);

            return [
              number,
              {
                draft: isDraft,
                author: author?.login ?? null,
                authorId: author?.id,
                reviewers: reviewerSummary(reviewRequests, latestOpinionatedReviews),
                comments: totalCommentsCount,
                requestedUserIds:
                  reviewRequests?.nodes?.flatMap((node) => node?.requestedReviewer?.id ?? []) ?? [],
                path: headRepository?.nameWithOwner.toLowerCase(),
                branch: headRefName,
                sha: headRefOid,
                reviewDecision,
                mergeStateStatus,
                canConfirmMerge:
                  checksVerified &&
                  headRefOid.length > 0 &&
                  reviewDecision !== undefined &&
                  reviewRequests !== null &&
                  (reviewDecision !== null || !incomplete),
                additions,
                deletions,
                createdAt,
                updatedAt,
                ...(!checksVerified && {
                  checksUnavailable: failedChecks.get(number) ?? "unverified",
                }),
                checks: checksVerified ? (statusCheckRollup?.state ?? null) : null,
              },
            ];
          },
        ),
      ),
    },
  };
}

export type PullRequestDetails = ReturnType<typeof answerFor>["details"];

interface PageRequest<R> {
  readonly repository: R;
  readonly after?: string;
}

const isGatewayFailure = ({ status }: ConnectionFailure) =>
  status === 502 || status === 503 || status === 504;

const readPullRequestPage = Effect.fnUntraced(function* <R extends GithubRepository>(
  token: string,
  requests: ReadonlyArray<PageRequest<R>>,
) {
  const parameters = requests.map(
    (_, index) => `$owner${index}: String!, $name${index}: String!, $after${index}: String`,
  );

  const selections = requests.map(
    ({ after }, index) =>
      `repository${index}: repository(owner: $owner${index}, name: $name${index}) {
        id nameWithOwner isPrivate viewerPermission
        pullRequests(states: OPEN, first: ${after === undefined ? 10 : 100}, after: $after${index}, orderBy: { field: UPDATED_AT, direction: DESC }) {
          pageInfo { hasNextPage endCursor }
          nodes { ...OpenPull }
        }
      }`,
  );

  const { answered, errors, nearLimit } = yield* ask(
    token,
    {
      query: requests.length
        ? `query(${parameters.join(", ")}) { viewer { id login } ${selections.join(" ")} } ${openPullRequests}`
        : "query { viewer { id login } }",
      variables: Object.fromEntries(
        requests.flatMap(({ repository: { owner, name }, after }, index) => {
          const variables: [string, string][] = [
            [`owner${index}`, owner],
            [`name${index}`, name],
          ];

          if (after !== undefined) {
            variables.push([`after${index}`, after]);
          }

          return variables;
        }),
      ),
    },
    Schema.Record(Schema.String, Schema.Unknown),
  ).pipe(
    Effect.retry({ times: 1, schedule: Schedule.spaced("1 second"), while: isGatewayFailure }),
  );

  const answers = requests.map(({ repository }, index) => {
    const alias = `repository${index}`;
    const address = Option.getOrUndefined(Schema.decodeUnknownOption(Address)(answered[alias]));

    const transferred =
      address !== undefined &&
      address.nameWithOwner.split("/")[0]?.toLowerCase() !== repository.owner.toLowerCase();

    const failures = errors.filter(({ path }) => !path || path[0] === alias);

    const page = transferred
      ? null
      : Option.getOrNull(Schema.decodeUnknownOption(Repository)(answered[alias]));

    const failedChecks = new Map<number, "denied" | "unverified">();

    for (const { path, type } of failures) {
      if (path?.includes("statusCheckRollup")) {
        const pull = page?.pullRequests.nodes[Number(path[3])];

        if (pull) {
          failedChecks.set(pull.number, type === "FORBIDDEN" ? "denied" : "unverified");
        }
      }
    }

    return {
      repository,
      transferred,
      nameWithOwner: transferred ? undefined : address?.nameWithOwner,
      page,
      failedChecks,
      incomplete: failures.some(
        ({ path }) =>
          !path?.includes("statusCheckRollup") &&
          !path?.includes("latestOpinionatedReviews") &&
          path?.at(-1) !== "combinedSlug" &&
          !path?.includes("totalCommentsCount"),
      ),
      partial: failures.length > 0,
    };
  });

  const viewer = Option.getOrNull(Schema.decodeUnknownOption(Account)(answered.viewer));

  return { answers, nearLimit, viewer };
});

function combinePages(first: Repository, next: Repository): Repository {
  const known = new Set(first.pullRequests.nodes.flatMap((node) => (node ? [node.number] : [])));

  return {
    ...first,
    pullRequests: {
      pageInfo: next.pullRequests.pageInfo,
      nodes: [
        ...first.pullRequests.nodes,
        ...next.pullRequests.nodes.filter((node) => !node || !known.has(node.number)),
      ],
    },
  };
}

export const readPullRequests = Effect.fnUntraced(function* <R extends GithubRepository>(
  token: string,
  repositories: ReadonlyArray<R>,
) {
  const first = yield* readPullRequestPage(
    token,
    repositories.map((repository) => ({ repository })),
  );

  const assembled = new Map(first.answers.map((answer) => [answer.repository, answer]));
  let nearLimit = first.nearLimit;
  let failure: ConnectionFailure | null = null;
  const cursors = new Map<R, Set<string>>();

  const nextRequests = () =>
    [...assembled.values()].flatMap(({ repository, page }) => {
      const info = page?.pullRequests.pageInfo;

      if (!info?.hasNextPage || !info.endCursor) {
        return [];
      }

      const seen = cursors.get(repository) ?? new Set<string>();

      if (seen.has(info.endCursor)) {
        return [];
      }

      seen.add(info.endCursor);
      cursors.set(repository, seen);

      return [{ repository, after: info.endCursor }];
    });

  for (let requests = nextRequests(); requests.length; requests = nextRequests()) {
    const page = yield* Effect.result(readPullRequestPage(token, requests));

    if (Result.isFailure(page)) {
      failure = page.failure;
      break;
    }

    nearLimit ||= page.success.nearLimit;

    for (const next of page.success.answers) {
      const previous = assembled.get(next.repository);

      if (!previous?.page) {
        continue;
      }

      if (next.transferred) {
        assembled.set(next.repository, next);
        continue;
      }

      if (!next.page) {
        continue;
      }

      if (
        next.nameWithOwner !== previous.nameWithOwner ||
        next.page.id !== previous.page.id ||
        next.page.isPrivate !== previous.page.isPrivate ||
        next.page.viewerPermission !== previous.page.viewerPermission
      ) {
        assembled.set(next.repository, {
          ...next,
          page: {
            ...next.page,
            pullRequests: { ...next.page.pullRequests, pageInfo: { hasNextPage: false } },
          },
          incomplete: true,
          partial: true,
        });
        continue;
      }

      assembled.set(next.repository, {
        ...previous,
        page: combinePages(previous.page, next.page),
        failedChecks: new Map([...previous.failedChecks, ...next.failedChecks]),
        incomplete: previous.incomplete || next.incomplete,
        partial: previous.partial || next.partial,
      });
    }

    if (nearLimit) {
      break;
    }
  }

  return {
    answers: [...assembled.values()].map(
      ({ page, incomplete, partial, failedChecks, ...address }) => ({
        ...address,
        answer:
          page &&
          answerFor(
            page,
            incomplete || page.pullRequests.pageInfo.hasNextPage,
            partial,
            failedChecks,
          ),
        isPrivate: page?.isPrivate ?? false,
      }),
    ),
    nearLimit,
    failure,
    viewer: first.viewer,
  };
});
