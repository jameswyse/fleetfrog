import { Predicate, Schema } from "effect";

const Asked = Schema.fromJsonString(
  Schema.Struct({
    query: Schema.String,
    variables: Schema.Record(Schema.String, Schema.String),
  }),
);

interface TestPullRequest {
  readonly number: number;
  readonly branch: string;
  readonly fork?: string;
  readonly mine?: boolean;
  readonly review?: boolean;
  readonly sha?: string;
  readonly checks?: string | null;
  readonly checksSha?: string;
  readonly comments?: number;
  readonly reviews?: ReadonlyArray<{ readonly login: string; readonly state: string }>;
  readonly team?: string | null;
  readonly moreReviews?: boolean;
  readonly updatedAt?: string;
}

interface TestRepository {
  readonly canonical?: string;
  readonly id?: string;
  readonly listError?: boolean;
  readonly fieldError?: boolean;
  readonly checkError?: "commit" | "rollup" | "all";
  readonly permission?: "READ" | "WRITE" | "ADMIN";
  readonly private?: boolean;
  readonly open: ReadonlyArray<TestPullRequest>;
}

const answerFor = (
  path: string,
  {
    permission = "ADMIN",
    private: isPrivate = true,
    open,
    canonical,
    id,
    fieldError,
    checkError,
  }: TestRepository,
  after: number,
  first: number,
) => ({
  id,
  nameWithOwner: canonical ?? path,
  isPrivate,
  viewerPermission: permission,
  pullRequests: {
    pageInfo: {
      hasNextPage: open.length > after + first,
      endCursor: open.length > after + first ? String(after + first) : null,
    },
    nodes: open
      .slice(after, after + first)
      .map(
        (
          {
            number,
            branch,
            fork,
            mine = false,
            review,
            sha = "tip",
            checks = "SUCCESS",
            checksSha,
            comments,
            reviews,
            team,
            moreReviews,
            updatedAt,
          },
          index,
        ) => ({
          author: mine ? { login: "gardener", id: "gardener-id" } : { login: "bee", id: "bee-id" },
          headRefOid: sha,
          mergeStateStatus: review ? "BLOCKED" : "CLEAN",
          reviewDecision: review ? "REVIEW_REQUIRED" : "APPROVED",
          additions: 120,
          deletions: 35,
          createdAt: "2026-01-01T10:00:00Z",
          updatedAt: updatedAt ?? "2026-01-02T10:00:00Z",
          headRepository: {
            nameWithOwner: fork
              ? (canonical ?? path).replace(/^[^/]+/u, fork)
              : (canonical ?? path),
          },
          reviewRequests: fieldError
            ? null
            : {
                pageInfo: { hasNextPage: false },
                nodes: [
                  ...(review
                    ? [{ requestedReviewer: { id: "gardener-id", login: "gardener" } }]
                    : []),
                  ...(team ? [{ requestedReviewer: { combinedSlug: team } }] : []),
                  ...(team === null ? [{ requestedReviewer: null }] : []),
                ],
              },
          totalCommentsCount: comments ?? 0,
          latestOpinionatedReviews: {
            pageInfo: { hasNextPage: moreReviews ?? false },
            nodes: (reviews ?? []).map(({ login, state }) => ({ author: { login }, state })),
          },
          statusCheckRollup:
            checks === null || checkError === "all" || (index === 0 && checkError === "rollup")
              ? null
              : {
                  state: checks,
                  commit: index === 0 && checkError === "commit" ? null : { oid: checksSha ?? sha },
                },
          number,
          title: `Pull request ${number}`,
          url: `https://github.com/${canonical ?? path}/pull/${number}`,
          headRefName: branch,
          isDraft: false,
          isCrossRepository: fork !== undefined,
          viewerDidAuthor: mine,
          headRepositoryOwner: { login: fork ?? "orchard" },
        }),
      ),
  },
});

export function testGithub(
  tokenOwners: Map<string, string>,
  repositories: Map<string, TestRepository>,
  actions?: (request: Request, after?: string) => Response,
) {
  const viewers = new Map<string, string>();

  const requests: Array<{
    readonly url: string;
    readonly tokenOwner: string | undefined;
    readonly asked: ReadonlyArray<string>;
    readonly pageSizes: ReadonlyArray<number>;
    readonly query: string;
  }> = [];

  const tokenExpiries = new Map<string, string | Promise<string>>();
  const expiryRequests: Array<string | undefined> = [];

  const workflows: Array<Response | ((request: Request) => Response | Promise<Response>)> = [];
  const workflowRequests: Array<{ url: string; etag: string | null }> = [];
  const billingRequests: Array<string> = [];

  const usage = new Map<
    string,
    | ReadonlyArray<unknown>
    | Promise<ReadonlyArray<unknown>>
    | Response
    | ((url: URL) => ReadonlyArray<unknown> | Response)
  >();

  const allowance = { limit: 5000, remaining: 4999 };

  let refuse:
    | ((asked: ReadonlyArray<string>) => Response | Promise<Response | null> | null)
    | null = null;

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const token = request.headers.get("authorization")?.replace("Bearer ", "") ?? "";
    const tokenOwner = tokenOwners.get(token);

    if (
      request.url.startsWith("https://api.github.com/users/") &&
      !request.url.includes("/settings/")
    ) {
      const login = request.url.split("/").at(-1)?.toLowerCase();

      if (login === "gardenre" && token) {
        return new Response(null, { status: 401 });
      }

      if (login === "piper_orchard" && tokenOwner === "orchard") {
        return Response.json({ login, node_id: "piper-id", type: "User" });
      }

      return login === "gardener" && !request.headers.has("authorization")
        ? Response.json({ login, node_id: "gardener-id", type: "User" })
        : new Response(null, { status: 404 });
    }

    if (!actions && request.url.includes("/actions/runs?")) {
      workflowRequests.push({ url: request.url, etag: request.headers.get("if-none-match") });

      const reply = workflows.shift();

      return Predicate.isFunction(reply)
        ? reply(request)
        : (reply ?? new Response(null, { status: 404 }));
    }

    if (request.url === "https://api.github.com/rate_limit") {
      expiryRequests.push(tokenOwner);
      const expiry = await tokenExpiries.get(token);

      return Response.json(
        {},
        { headers: expiry ? { "github-authentication-token-expiration": expiry } : {} },
      );
    }

    if (request.url.includes("/settings/billing/usage?")) {
      billingRequests.push(request.url);
      const source = tokenOwner && (await usage.get(tokenOwner));
      const usageItems = Predicate.isFunction(source) ? source(new URL(request.url)) : source;

      if (usageItems instanceof Response) {
        return usageItems;
      }

      return usageItems ? Response.json({ usageItems }) : new Response(null, { status: 403 });
    }

    if (actions && request.url.includes("/actions/runs")) {
      return actions(request);
    }

    const { query, variables } = Schema.decodeSync(Asked)(await request.text());

    if (actions && query.includes("PUSHED_AT")) {
      return actions(request, variables.after);
    }

    const asked = Object.keys(variables)
      .filter((name) => name.startsWith("owner"))
      .map((name) => `${variables[name]}/${variables[name.replace("owner", "name")]}`);

    const pageSizes = Array.from(query.matchAll(/pullRequests\([^)]*?first:\s*(\d+)/gu), (match) =>
      Number(match[1]),
    );

    requests.push({ url: request.url, tokenOwner, asked, pageSizes, query });

    if (tokenOwner === undefined) {
      return Response.json({ message: "Bad credentials" }, { status: 401 });
    }

    const login = viewers.get(tokenOwner) ?? "gardener";
    const viewer = { id: login + "-id", login };

    if (asked.length === 0) {
      return Response.json({ data: { viewer } });
    }

    const refusal = await refuse?.(asked);

    if (refusal) {
      return refusal;
    }

    const readable = (path: string) => {
      const repository = repositories.get(path);

      return repository?.private === false || path.startsWith(`${tokenOwner}/`)
        ? repository
        : undefined;
    };

    const missing = asked.flatMap((path, index) => {
      if (readable(path)?.open[0]?.team === null) {
        return [
          {
            type: "FORBIDDEN",
            path: [
              `repository${index}`,
              "pullRequests",
              "nodes",
              0,
              "reviewRequests",
              "nodes",
              0,
              "requestedReviewer",
              "combinedSlug",
            ],
            message: "Unavailable",
          },
        ];
      }

      const repository = readable(path);

      if (repository?.checkError) {
        const denied =
          repository.checkError === "all" ? repository.open : repository.open.slice(0, 1);

        return denied.map((_, offset) => ({
          type: "FORBIDDEN",
          path: [
            `repository${index}`,
            "pullRequests",
            "nodes",
            offset,
            "statusCheckRollup",
            ...(repository.checkError === "commit" ? ["commit"] : []),
          ],
          message: "Unavailable",
        }));
      }

      return readable(path)?.fieldError
        ? [
            {
              type: "FORBIDDEN",
              path: [`repository${index}`, "pullRequests", "nodes", "0", "reviewRequests"],
              message: "Unavailable",
            },
          ]
        : readable(path)
          ? []
          : [{ type: "NOT_FOUND", path: [`repository${index}`], message: "Could not resolve" }];
    });

    return Response.json(
      {
        data: {
          viewer: query.includes("viewer { id login }") ? viewer : null,
          ...Object.fromEntries(
            asked.map((path, index) => {
              const repository = readable(path);

              const answer = repository
                ? answerFor(
                    path,
                    repository,
                    Number(variables[`after${index}`] ?? 0),
                    pageSizes[index] ?? 0,
                  )
                : null;

              return [
                `repository${index}`,
                repository?.listError ? { ...answer, pullRequests: null } : answer,
              ];
            }),
          ),
        },
        ...(missing.length > 0 && { errors: missing }),
      },
      {
        headers: {
          "x-ratelimit-limit": String(allowance.limit),
          "x-ratelimit-remaining": String(allowance.remaining),
        },
      },
    );
  };

  return {
    fetch,
    requests,
    repositories,
    tokenOwners,
    viewers,
    tokenExpiries,
    billingRequests,
    workflows,
    workflowRequests,
    usage,
    expiryRequests,
    allowance,
    answerReadsWith: (next: typeof refuse) => {
      refuse = next;
    },
  };
}
