import { Schema } from "effect";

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
}

interface TestRepository {
  readonly permission?: "READ" | "WRITE" | "ADMIN";
  readonly private?: boolean;
  readonly open: ReadonlyArray<TestPullRequest>;
}

const answerFor = (
  path: string,
  { permission = "ADMIN", private: isPrivate = true, open }: TestRepository,
) => ({
  isPrivate,
  viewerPermission: permission,
  pullRequests: {
    nodes: open.map(({ number, branch, fork, mine = false }) => ({
      number,
      title: `Pull request ${number}`,
      url: `https://github.com/${path}/pull/${number}`,
      headRefName: branch,
      isDraft: false,
      isCrossRepository: fork !== undefined,
      viewerDidAuthor: mine,
      headRepositoryOwner: { login: fork ?? "orchard" },
    })),
  },
});

export function testGithub(token: string, repositories: Map<string, TestRepository>) {
  const requests: Array<{ readonly url: string; readonly asked: ReadonlyArray<string> }> = [];

  let refuse:
    | ((asked: ReadonlyArray<string>) => Response | Promise<Response | null> | null)
    | null = null;

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const { variables } = Schema.decodeSync(Asked)(await request.text());

    const asked = Object.keys(variables)
      .filter((name) => name.startsWith("owner"))
      .map((name) => `${variables[name]}/${variables[name.replace("owner", "name")]}`);

    requests.push({ url: request.url, asked });

    if (request.headers.get("authorization") !== `Bearer ${token}`) {
      return Response.json({ message: "Bad credentials" }, { status: 401 });
    }

    if (asked.length === 0) {
      return Response.json({ data: { viewer: { login: "gardener" } } });
    }

    const refusal = await refuse?.(asked);

    if (refusal) {
      return refusal;
    }

    const missing = asked.flatMap((path, index) =>
      repositories.has(path)
        ? []
        : [{ type: "NOT_FOUND", path: [`repository${index}`], message: "Could not resolve" }],
    );

    return Response.json({
      data: Object.fromEntries(
        asked.map((path, index) => {
          const repository = repositories.get(path);

          return [`repository${index}`, repository ? answerFor(path, repository) : null];
        }),
      ),
      ...(missing.length > 0 && { errors: missing }),
    });
  };

  return {
    fetch,
    requests,
    repositories,
    answerReadsWith: (next: typeof refuse) => {
      refuse = next;
    },
  };
}
