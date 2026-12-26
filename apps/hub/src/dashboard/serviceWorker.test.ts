import vm from "node:vm";

import { assert, describe, test } from "ubqtest";

import { serviceWorker } from "./serviceWorker.ts";

interface Navigation {
  readonly method: string;
  readonly mode: string;
  readonly destination: string;
  readonly url: string;
}

interface FetchEvent {
  readonly request: Navigation;
  readonly respondWith: (response: Promise<Response>) => void;
}

function startWorker(answer: () => Promise<Response>) {
  const listeners = new Map<string, (event: FetchEvent) => void>();

  vm.runInNewContext(serviceWorker, {
    Response,
    URL,
    addEventListener: (type: string, listener: (event: FetchEvent) => void) =>
      listeners.set(type, listener),
    fetch: answer,
  });

  return (request: Partial<Navigation>) => {
    const answers: Array<Promise<Response>> = [];

    listeners.get("fetch")?.({
      request: {
        method: "GET",
        mode: "navigate",
        destination: "document",
        url: "https://fleet.example/usage",
        ...request,
      },
      respondWith: (response: Promise<Response>) => answers.push(response),
    });

    return answers[0] ?? null;
  };
}

const offline = () => Promise.reject(new TypeError("Failed to fetch"));

describe("opening the dashboard", () => {
  test("shows FleetFrog's own page without a connection", async () => {
    const response = await startWorker(offline)({});

    assert(response);
    assert.equal(response.status, 503);
    assert.match(await response.text(), /Can't reach FleetFrog/u);
  });

  for (const status of [502, 503, 504]) {
    test(`shows it when a proxy answers ${status} for the hub`, async () => {
      const answer = () => Promise.resolve(new Response("No server", { status }));
      const response = await startWorker(answer)({});

      assert(response);
      assert.match(await response.text(), /Can't reach FleetFrog/u);
    });
  }

  test("passes on what the hub answers", async () => {
    const answer = () =>
      Promise.resolve(
        new Response("starting", { status: 503, headers: { "x-fleetfrog-hub": "starting" } }),
      );

    const response = await startWorker(answer)({});

    assert(response);
    assert.equal(await response.text(), "starting");
  });
});

describe("leaves to the browser", () => {
  for (const [name, request] of [
    ["signing in through a provider", { url: "https://fleet.example/auth/oidc/callback?code=1" }],
    ["a form that is submitted", { method: "POST" }],
    ["a saved page in a frame", { destination: "iframe" }],
    ["scripts and data", { mode: "cors", destination: "" }],
  ] as const) {
    test(name, () => {
      let sent = 0;

      const answer = () => {
        sent += 1;

        return offline();
      };

      assert.equal(startWorker(answer)(request), null);
      assert.equal(sent, 0);
    });
  }
});
