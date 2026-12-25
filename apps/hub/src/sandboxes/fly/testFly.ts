interface TestSprite {
  readonly name: string;
  readonly status?: string;
  readonly alwaysOn?: boolean;
  readonly spendLimitReached?: boolean;
}

const list = (sprites: ReadonlyArray<TestSprite>) =>
  sprites.map(({ name, status = "running", alwaysOn = false, spendLimitReached = false }) => ({
    id: `id-${name}`,
    name,
    organization: "orchard-secret",
    ref: `default/${name}`,
    status,
    url: `https://${name}-secret.sprites.app`,
    url_settings: { auth: "sprite" },
    created_at: "2026-12-01T09:00:00.000000Z",
    updated_at: "2026-12-05T09:00:00.000000Z",
    last_running_at: "2026-12-05T09:00:00Z",
    last_warming_at: null,
    version: null,
    environment_version: null,
    labels: [],
    services: {},
    config: {
      init: "auto",
      image_url: "ghcr.io/superfly/s2-default",
      max_cpus: 2,
      max_ram_gb: 4,
      max_disk_gb: 100,
      ...(alwaysOn && { auto_idle: false }),
    },
    ...(spendLimitReached && {
      stop_reason: { reason: "spend_limit", at: "2026-12-05T08:00:00Z" },
    }),
  }));

export function testFly(token: string, sprites: ReadonlyArray<TestSprite>) {
  const requests: Array<string> = [];

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const { method, url, headers } = new Request(input, init);
    const { pathname, searchParams } = new URL(url);

    requests.push(`${method} ${pathname}`);

    if (headers.get("authorization") !== `Bearer ${token}`) {
      return Response.json({ error: "authentication failed" }, { status: 401 });
    }

    if (headers.get("sprites-api-version") !== "2026-12-01") {
      return Response.json({ error: "unsupported version" }, { status: 409 });
    }

    const start = Number(searchParams.get("continuation_token") ?? 0);
    const end = start + Number(searchParams.get("max_results") ?? 50);
    const more = end < sprites.length;

    return Response.json({
      name: "orchard-secret",
      sprites: list(sprites.slice(start, end)),
      has_more: more,
      next_continuation_token: more ? String(end) : null,
    });
  };

  return { key: token, fetch, requests };
}
