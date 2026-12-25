import { isDeepStrictEqual } from "node:util";

export const clientSecret = "tskey-client-kSeed1CNTRL-seedseedseed";

const defaults = {
  user: "gardener@example.com",
  os: "linux",
  addresses: ["100.64.0.1", "fd7a:115c:a1e0::1"],
  authorized: true,
  isExternal: false,
  isEphemeral: false,
  clientVersion: "1.98.2-tb1b1a7d2c-g3f1d2c4e5",
  updateAvailable: false,
  connectedToControl: true,
  lastSeen: "2026-12-05T09:29:00Z",
  keyExpiryDisabled: false,
  expires: "2027-05-01T00:00:00Z",
};

export type TestDevice = { readonly nodeId: string; readonly name: string } & Partial<
  typeof defaults
>;

export const testDevice = (name: string, overrides: Partial<typeof defaults> = {}): TestDevice => ({
  ...defaults,
  nodeId: `n${name}CNTRL`,
  name: `${name}.tail1234.ts.net`,
  ...overrides,
});

const failure = (status: number, message: string) => Response.json({ message }, { status });

export function testTailscale(devices: Array<TestDevice>) {
  const requests: Array<string> = [];
  const scopes: Array<string | null> = [];
  const tokens = new Set<string>();
  let issued = 0;
  let refuse: ((path: string) => Response | null) | null = null;

  const issueToken = (body: URLSearchParams) => {
    scopes.push(body.get("scope"));

    const isClient = isDeepStrictEqual(
      ["client_id", "client_secret", "grant_type"].map((field) => body.get(field)),
      ["kSeed1CNTRL", clientSecret, "client_credentials"],
    );

    if (!isClient) {
      return failure(401, "API token invalid");
    }

    const token = `tskey-api-${(issued += 1)}`;
    tokens.add(token);

    return Response.json({
      access_token: token,
      token_type: "Bearer",
      expires_in: 3600,
      scope: "devices:core:read",
    });
  };

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const path = new URL(request.url).pathname.replace("/api/v2", "");
    requests.push(`${request.method} ${path}`);
    const refused = refuse?.(path);

    if (refused) {
      return refused;
    }

    if (path === "/oauth/token" && request.method === "POST") {
      return issueToken(new URLSearchParams(await request.text()));
    }

    if (path !== "/tailnet/-/devices" || request.method !== "GET") {
      return failure(404, "not found");
    }

    const token = request.headers.get("authorization")?.replace("Bearer ", "") ?? "";

    return tokens.has(token) ? Response.json({ devices }) : failure(401, "API token invalid");
  };

  return {
    fetch,
    requests,
    scopes,
    forgetTokens: () => tokens.clear(),
    refuseWith: (status: number, onlyPath: string, headers: Record<string, string> = {}) => {
      refuse = (path) =>
        path === onlyPath ? Response.json({ message: "refused" }, { status, headers }) : null;
    },
  };
}
