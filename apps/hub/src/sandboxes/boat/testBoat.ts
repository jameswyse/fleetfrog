interface TestSandbox {
  readonly name: string;
  readonly state?: "running" | "archiving" | "error";
  readonly awakeSince?: string;
  readonly stopsAt?: string | null;
  readonly stoppedAt?: string;
  readonly startedWith?: string;
  readonly labels?: Readonly<Record<string, string>> | null;
  readonly multiplier?: number;
  readonly seconds?: number;
  readonly dollars?: number;
  readonly sampledAt?: string;
  readonly lifetime?: {
    readonly seconds: number;
    readonly peakCpu: number;
    readonly peakMemoryBytes: number;
  };
}

const readings = {
  cpuPct: 12.5,
  memPct: 31.2,
  diskPct: 18.4,
  ioPct: 0,
  memUsedMB: 2496,
  memTotalMB: 7940,
  diskUsedGB: 9.2,
  diskTotalGB: 50,
};

const refusal = (status: number, code: string) =>
  Response.json({ ok: false, type: "sandbox.error", status, code, message: code }, { status });

const listQuery = new Set(["state", "day", "include", "orderBy", "sort", "limit", "cursor"]);

export function testBoat(key: string, sandboxes: Array<TestSandbox>) {
  const requests: Array<{ readonly url: URL; readonly redirect: string }> = [];
  let refuse: ((path: string) => Response | null) | null = null;
  let pageSize = 200;
  const deleted = new Map<string, TestSandbox & { readonly deletedAt: string }>();

  const list = ({ searchParams }: URL) => {
    if ([...searchParams.keys()].some((name) => !listQuery.has(name))) {
      return refusal(400, "invalid_query");
    }

    const start = Number(searchParams.get("cursor") ?? 0);
    const end = start + pageSize;
    const include = searchParams.get("include")?.split(",") ?? [];

    const day = searchParams.get("day");

    const matches = ({ awakeSince = "", stoppedAt }: TestSandbox) =>
      searchParams.get("state") === "!archived"
        ? stoppedAt === undefined
        : stoppedAt !== undefined &&
          (day === null || (awakeSince.slice(0, 10) <= day && day <= stoppedAt.slice(0, 10)));

    const kept = sandboxes.flatMap((sandbox) =>
      matches(sandbox) ? [{ ...sandbox, id: `bx_${sandbox.name}` }] : [],
    );

    const longestAwakeFirst = kept.toSorted((one, other) =>
      (one.awakeSince ?? "9999").localeCompare(other.awakeSince ?? "9999"),
    );

    const ordered =
      searchParams.get("orderBy") === "awakeSince" && searchParams.get("sort") === "asc"
        ? longestAwakeFirst
        : kept;

    return Response.json({
      ok: true,
      type: "sandbox.list",
      sandboxes: ordered
        .slice(start, end)
        .map(
          ({
            id,
            name,
            stoppedAt = null,
            state = stoppedAt === null ? "running" : "archived",
            awakeSince = null,
            stopsAt = "2026-12-31T00:00:00.000Z",
            startedWith = null,
            labels,
            multiplier = 1,
            seconds = 60,
            dollars = 0,
          }) => ({
            id,
            name,
            state,
            vcpu: 4 * multiplier,
            memoryGB: 8 * multiplier,
            billingMultiplier: multiplier,
            archiveAfter: state === "running" ? stopsAt : null,
            stoppedAt,
            desktopUrl: "https://desktop.example/stream.html?token=desktop-secret",
            createdBy: "gardener@example.com",
            ...(include.includes("awakeSince") && {
              awakeSince: state === "running" ? awakeSince : null,
            }),
            ...(include.includes("createdByApiKey") && {
              createdByApiKey: startedWith === null ? null : { id: "key_1", name: startedWith },
            }),
            ...(labels !== undefined && { labels }),
            ...(include.includes("cost") && {
              cost: { since: "2026-12-01T00:00:00.000Z", seconds, dollars },
            }),
          }),
        ),
      pageInfo: {
        nextCursor: end < kept.length ? String(end) : null,
        hasMore: end < kept.length,
        limit: pageSize,
      },
    });
  };

  const metrics = (id: string) => {
    const sandbox = sandboxes.find(({ name }) => `bx_${name}` === id);

    if (sandbox === undefined) {
      return refusal(404, "sandbox_not_found");
    }

    return Response.json({
      ok: true,
      type: "sandbox.metrics",
      range: "1h",
      series: [],
      current:
        sandbox.sampledAt === undefined ? null : { ts: Date.parse(sandbox.sampledAt), ...readings },
      processes: [{ pid: 4121, name: "secret-process", cpuPercent: 48.1, memoryMB: 1930 }],
    });
  };

  const usage = (id: string, { searchParams }: URL) => {
    const sandbox = deleted.get(id) ?? sandboxes.find(({ name }) => `bx_${name}` === id);

    if (sandbox === undefined) {
      return refusal(404, "sandbox_not_found");
    }

    return Response.json({
      ok: true,
      type: "sandbox.usage",
      sandboxId: id,
      since: searchParams.get("since"),
      billingMultiplier: sandbox.multiplier ?? 1,
      seconds:
        (searchParams.has("since")
          ? sandbox.seconds
          : (sandbox.lifetime?.seconds ?? sandbox.seconds)) ?? 0,
      dollars: sandbox.dollars ?? 0,
      running: false,
      deletedAt: deleted.get(id)?.deletedAt ?? null,
      peakCpu: sandbox.lifetime?.peakCpu ?? null,
      peakMemoryBytes: sandbox.lifetime?.peakMemoryBytes ?? null,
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

    const one = /^\/api\/v1\/sandboxes\/(?<id>bx_[^/]+)\/(?<read>metrics|usage)$/.exec(
      url.pathname,
    )?.groups;

    if (one?.id !== undefined) {
      return one.read === "metrics" ? metrics(one.id) : usage(one.id, url);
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
    key,
    fetch,
    requests,
    sandboxes,
    remove: (
      name: string,
      last?: { readonly deletedAt: string } & Pick<TestSandbox, "seconds" | "dollars">,
    ) => {
      const index = sandboxes.findIndex((sandbox) => sandbox.name === name);
      const [sandbox] = sandboxes.splice(index, 1);

      if (sandbox !== undefined && last !== undefined) {
        deleted.set(`bx_${name}`, { ...sandbox, ...last });
      }
    },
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
