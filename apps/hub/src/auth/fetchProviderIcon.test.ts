import { createServer, type ServerResponse } from "node:http";

import { Duration, Effect, Fiber, Option, Predicate } from "effect";
import { assert, test } from "ubqtest";

import { liveEffect, testEffect } from "@fleetfrog/testing/effectTest";

import { fetchProviderIcon } from "./fetchProviderIcon.ts";

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const ico = new Uint8Array([0x00, 0x00, 0x01, 0x00, 1, 2, 3]);

const site = (
  pages: Record<string, { type: string; body: string | Uint8Array } | { location: string }>,
) =>
  Effect.acquireRelease(
    Effect.promise(
      () =>
        new Promise<{ url: string; received: Set<string>; close: () => void }>((resolve) => {
          const received = new Set<string>();

          const server = createServer((request, response) => {
            const page = pages[request.url ?? ""];

            Object.keys(request.headers).forEach((name) => received.add(name));

            if (page !== undefined && "location" in page) {
              response.writeHead(302, page).end();

              return;
            }

            response.writeHead(page === undefined ? 404 : 200, {
              "content-type": page?.type ?? "text/plain",
            });
            response.end(page?.body ?? "");
          });

          server.listen(0, "127.0.0.1", () => {
            const address = server.address();
            const port = Predicate.isObject(address) ? address.port : 0;

            resolve({
              url: `http://127.0.0.1:${String(port)}`,
              received,
              close: () => server.close(),
            });
          });
        }),
    ),
    ({ close }) => Effect.sync(close),
  );

test(
  "takes the icon a provider's page links to, preferring the home-screen one",
  testEffect(() =>
    Effect.gen(function* () {
      const { url } = yield* site({
        "/": {
          type: "text/html",
          body: `<html><head>
          <link rel="shortcut icon" href="/favicon.ico">
          <link href='/static/touch.png?v=a%20b~c' rel="apple-touch-icon">
        </head></html>`,
        },
        "/static/touch.png?v=a%20b~c": { type: "image/png", body: png },
        "/favicon.ico": { type: "image/x-icon", body: ico },
      });

      assert.deepEqual(
        yield* fetchProviderIcon(`${url}/application/o/fleetfrog/`),
        Option.some({ data: png, mediaType: "image/png" }),
      );
    }).pipe(Effect.scoped),
  ),
);

test(
  "keeps FleetFrog's trace from the provider's site",
  testEffect(() =>
    Effect.gen(function* () {
      const { url, received } = yield* site({
        "/favicon.ico": { type: "image/x-icon", body: ico },
      });

      assert(Option.isSome(yield* fetchProviderIcon(url)));
      assert(received.has("host"));
      assert(!received.has("traceparent"));
      assert(!received.has("b3"));
    }).pipe(Effect.scoped),
  ),
);

test(
  "falls back to /favicon.ico, and finds nothing on a site without icons",
  testEffect(() =>
    Effect.gen(function* () {
      const withFavicon = yield* site({ "/favicon.ico": { type: "image/x-icon", body: ico } });
      const bare = yield* site({ "/": { type: "text/html", body: "<html></html>" } });

      assert.deepEqual(
        yield* fetchProviderIcon(withFavicon.url),
        Option.some({ data: ico, mediaType: "image/x-icon" }),
      );
      assert.deepEqual(yield* fetchProviderIcon(bare.url), Option.none());
    }).pipe(Effect.scoped),
  ),
);

test(
  "finds an icon linked relative to the page a site redirects to",
  testEffect(() =>
    Effect.gen(function* () {
      const { url } = yield* site({
        "/": { location: "/sign-in/start" },
        "/sign-in/start": { type: "text/html", body: '<link rel="icon" href="button.png">' },
        "/sign-in/button.png": { type: "image/png", body: png },
      });

      assert.deepEqual(
        yield* fetchProviderIcon(url),
        Option.some({ data: png, mediaType: "image/png" }),
      );
    }).pipe(Effect.scoped),
  ),
);

test(
  "skips an icon that is too large",
  testEffect(() =>
    Effect.gen(function* () {
      const large = new Uint8Array(257 * 1024);
      large.set(png);

      const { url } = yield* site({
        "/": { type: "text/html", body: '<link rel="icon" href="/large.png">' },
        "/large.png": { type: "image/png", body: large },
        "/favicon.ico": { type: "image/x-icon", body: ico },
      });

      assert.deepEqual(
        yield* fetchProviderIcon(url),
        Option.some({ data: ico, mediaType: "image/x-icon" }),
      );
    }).pipe(Effect.scoped),
  ),
);

const stalledSite = (answer: (response: ServerResponse) => void = () => {}) =>
  Effect.acquireRelease(
    Effect.promise(
      () =>
        new Promise<{
          url: string;
          requested: Promise<void>;
          abandoned: Promise<void>;
          close: () => void;
        }>((resolve) => {
          let markRequested = () => {};
          let markAbandoned = () => {};
          const requested = new Promise<void>((done) => (markRequested = done));
          const abandoned = new Promise<void>((done) => (markAbandoned = done));

          const server = createServer((request, response) => {
            request.socket.once("close", markAbandoned);
            markRequested();
            answer(response);
          });

          server.listen(0, "127.0.0.1", () => {
            const address = server.address();
            const port = Predicate.isObject(address) ? address.port : 0;

            resolve({
              url: `http://127.0.0.1:${String(port)}`,
              requested,
              abandoned,
              close: () => server.close(),
            });
          });
        }),
    ),
    ({ close }) => Effect.sync(close),
  );

test(
  "abandons a download when the request is cancelled",
  liveEffect(() =>
    Effect.gen(function* () {
      const provider = yield* stalledSite();
      const discovery = yield* Effect.forkChild(fetchProviderIcon(provider.url));

      yield* Effect.promise(() => provider.requested);
      yield* Fiber.interrupt(discovery);

      const abandoned = yield* Effect.promise(() => provider.abandoned).pipe(
        Effect.timeoutOption(Duration.seconds(2)),
      );

      assert(Option.isSome(abandoned));
    }).pipe(Effect.scoped),
  ),
);

test(
  "closes a page that answers with an error and never ends",
  liveEffect(() =>
    Effect.gen(function* () {
      const provider = yield* stalledSite((response) => {
        response.writeHead(503).write("Down for maintenance");
      });

      assert.deepEqual(yield* fetchProviderIcon(provider.url), Option.none());

      const abandoned = yield* Effect.promise(() => provider.abandoned).pipe(
        Effect.timeoutOption(Duration.seconds(2)),
      );

      assert(Option.isSome(abandoned));
    }).pipe(Effect.scoped),
  ),
);

test(
  "finds an icon on a page with thousands of tags it never closed",
  liveEffect(() =>
    Effect.gen(function* () {
      const { url } = yield* site({
        "/": {
          type: "text/html",
          body: `<link rel="icon" href="/pear.png">${"<link ".repeat(100_000)}`,
        },
        "/pear.png": { type: "image/png", body: png },
      });

      assert.deepEqual(
        yield* fetchProviderIcon(url),
        Option.some({ data: png, mediaType: "image/png" }),
      );
    }),
  ),
);
