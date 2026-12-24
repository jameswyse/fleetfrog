interface TestSandbox {
  readonly name: string;
  readonly state?: "running" | "error" | "archived";
  readonly awakeSince?: string;
  readonly dollars?: number;
}

const refusal = (status: number, code: string) =>
  Response.json({ ok: false, type: "sandbox.error", status, code, message: code }, { status });

const listQuery = new Set(["state", "include", "orderBy", "sort", "limit", "cursor"]);

export function testBoat(key: string, sandboxes: Array<TestSandbox>) {
  const requests: Array<{ readonly url: URL; readonly redirect: string }> = [];
  let refuse: ((path: string) => Response | null) | null = null;
  let pageSize = 200;

  const list = ({ searchParams }: URL) => {
    if ([...searchParams.keys()].some((name) => !listQuery.has(name))) {
      return refusal(400, "invalid_query");
    }

    const start = Number(searchParams.get("cursor") ?? 0);
    const end = start + pageSize;
    const include = searchParams.get("include")?.split(",") ?? [];

    const kept = sandboxes.flatMap((sandbox, index) =>
      searchParams.get("state") === "!archived" && sandbox.state === "archived"
        ? []
        : [{ ...sandbox, id: `bx_${index}` }],
    );

    const longestAwakeFirst = kept.toSorted((one, other) =>
      (one.awakeSince ?? "9999").localeCompare(other.awakeSince ?? "9999"),
    );

    const ordered =
      searchParams.get("orderBy") !== "awakeSince"
        ? kept
        : searchParams.get("sort") === "asc"
          ? longestAwakeFirst
          : longestAwakeFirst.toReversed();

    return Response.json({
      ok: true,
      type: "sandbox.list",
      sandboxes: ordered
        .slice(start, end)
        .map(({ id, name, state = "running", awakeSince = null, dollars = 0 }) => ({
          id,
          name,
          state,
          desktopUrl: "https://desktop.example/stream.html?token=desktop-secret",
          createdBy: "gardener@example.com",
          ...(include.includes("awakeSince") && { awakeSince }),
          ...(include.includes("cost") && {
            cost: { since: "2026-12-01T00:00:00.000Z", seconds: 60, dollars },
          }),
        })),
      pageInfo: {
        nextCursor: end < kept.length ? String(end) : null,
        hasMore: end < kept.length,
        limit: pageSize,
      },
    });
  };

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);

    requests.push({ url, redirect: request.redirect });

    if (request.headers.get("authorization") !== `Bearer ${key}`) {
      return refusal(401, "unauthorized");
    }

    const refused = refuse?.(url.pathname);

    if (refused) {
      return refused;
    }

    return url.pathname === "/api/v1/sandboxes/costs"
      ? Response.json({
          ok: true,
          type: "sandbox.costs",
          since: "2026-12-01T00:00:00.000Z",
          until: "2026-12-05T09:30:00.000Z",
          seconds: 2_520_000,
          dollars: 25.2,
          sandboxes: [],
          others: { count: 0, seconds: 0, dollars: 0 },
          deleted: { count: 37, seconds: 2_520_000, dollars: 25.2 },
        })
      : list(url);
  };

  return {
    fetch,
    requests,
    sandboxes,
    refuseWith: (status: number, code: string, onlyPath?: string) => {
      refuse = (path) =>
        onlyPath === undefined || path === onlyPath ? refusal(status, code) : null;
    },
    answerAgain: () => {
      refuse = null;
    },
    pagesOf: (size: number) => {
      pageSize = size;
    },
  };
}
