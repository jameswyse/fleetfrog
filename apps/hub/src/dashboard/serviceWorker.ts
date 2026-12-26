import { HttpRouter, HttpServerResponse } from "effect/http";

import { hubHeader } from "@fleetfrog/protocol/dashboard/hubHeader";

import { waitingPage } from "./waitingPage.ts";

const page = waitingPage({
  title: "Can't reach FleetFrog",
  status: "Check your connection, and that the hub is running.",
});

export const serviceWorker = `const page = ${JSON.stringify(page)};

function unreachable() {
  return new Response(page, {
    status: 503,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
  });
}

async function open(request) {
  try {
    const response = await fetch(request);

    return response.status >= 502 && !response.headers.has(${JSON.stringify(hubHeader)})
      ? unreachable()
      : response;
  } catch {
    return unreachable();
  }
}

addEventListener("install", () => skipWaiting());
addEventListener("activate", (event) => event.waitUntil(clients.claim()));

addEventListener("fetch", (event) => {
  const { method, mode, destination, url } = event.request;

  if (
    method === "GET" &&
    mode === "navigate" &&
    destination === "document" &&
    !new URL(url).pathname.startsWith("/auth/")
  ) {
    event.respondWith(open(event.request));
  }
});
`;

export const ServiceWorkerRoute = HttpRouter.add(
  "GET",
  "/service-worker.js",
  HttpServerResponse.text(serviceWorker, {
    contentType: "text/javascript; charset=utf-8",
    headers: { "cache-control": "no-cache" },
  }),
);
