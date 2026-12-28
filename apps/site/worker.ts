import { countHubCheck, readHubCheck, type HubChecksNamespace } from "./hubChecks.ts";
import site from "./package.json" with { type: "json" };

export { HubChecks } from "./hubChecks.ts";

interface Env {
  readonly ASSETS: { fetch: (request: Request) => Promise<Response> };
  readonly HUB_CHECKS?: HubChecksNamespace;
}

interface Context {
  readonly waitUntil: (work: Promise<void>) => void;
}

async function latestRelease(
  request: Request,
  checks: HubChecksNamespace | undefined,
  context: Context,
): Promise<Response> {
  if (request.method === "POST") {
    const check = await readHubCheck(request);

    if (check !== null && checks !== undefined) {
      context.waitUntil(countHubCheck(checks, check));
    }
  }

  return Response.json({ version: site.version }, { headers: { "cache-control": "no-store" } });
}

// oxlint-disable-next-line import/no-default-export -- Workers loads the default export as the Worker's handlers.
export default {
  fetch(request: Request, env: Env, context: Context): Response | Promise<Response> {
    const url = new URL(request.url);

    if (url.hostname === "www.fleetfrog.dev") {
      url.protocol = "https:";
      url.hostname = "fleetfrog.dev";

      return Response.redirect(url, 301);
    }

    return url.pathname === "/api/releases/latest"
      ? latestRelease(request, env.HUB_CHECKS, context)
      : env.ASSETS.fetch(request);
  },
};
