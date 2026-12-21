import { createServer } from "node:http";

import { Duration, Effect, Fiber, Layer, Option, Predicate, SubscriptionRef } from "effect";
import { assert, test } from "ubqtest";

import { liveEffect, testEffect } from "@fleetfrog/testing/effectTest";

import { TestDatabase } from "../persistence/testDatabase.ts";
import { fetchProviderIcon, iconType, ProviderIconStore } from "./providerIconStore.ts";

import type { ProviderIconSource } from "@fleetfrog/protocol/domain/user";

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const ico = new Uint8Array([0x00, 0x00, 0x01, 0x00, 1, 2, 3]);

const site = (pages: Record<string, { type: string; body: string | Uint8Array }>) =>
  Effect.acquireRelease(
    Effect.promise(
      () =>
        new Promise<{ url: string; close: () => void }>((resolve) => {
          const server = createServer((request, response) => {
            const page = pages[request.url ?? ""];

            response.writeHead(page === undefined ? 404 : 200, {
              "content-type": page?.type ?? "text/plain",
            });
            response.end(page?.body ?? "");
          });

          server.listen(0, "127.0.0.1", () => {
            const address = server.address();
            const port = Predicate.isObject(address) ? address.port : 0;

            resolve({ url: `http://127.0.0.1:${String(port)}`, close: () => server.close() });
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
          <link href='/static/touch.png' rel="apple-touch-icon">
        </head></html>`,
        },
        "/static/touch.png": { type: "image/png", body: png },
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

const stalledSite = Effect.acquireRelease(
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

        const server = createServer((request) => {
          request.socket.once("close", markAbandoned);
          markRequested();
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
      const provider = yield* stalledSite;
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

test("reads the image type from its bytes and refuses anything else", () => {
  assert.equal(iconType(png), "image/png");
  assert.equal(iconType(new TextEncoder().encode(' <?xml version="1.0"?><svg/>')), "image/svg+xml");
  assert.equal(iconType(new TextEncoder().encode("<html><script>alert(1)</script>")), null);
  assert.equal(iconType(new Uint8Array(300 * 1024).fill(0x89)), null);
});

const storedIcon = (source: ProviderIconSource, byte: number) => ({
  mediaType: "image/png" as const,
  data: Uint8Array.of(byte),
  source,
});

const uploadedIcon = (byte: number) => storedIcon("uploaded", byte);

const TestIconStore = ProviderIconStore.layer.pipe(Layer.provide(TestDatabase));

test(
  "replaces and clears the stored icon",
  testEffect(() =>
    Effect.gen(function* () {
      const icons = yield* ProviderIconStore;

      yield* icons.replace(uploadedIcon(1));
      yield* icons.replace(uploadedIcon(2));

      const replacedId = (yield* SubscriptionRef.get(icons.current))?.id ?? "";

      assert.deepEqual(
        Option.getOrUndefined(yield* icons.find(replacedId))?.data,
        Uint8Array.of(2),
      );

      yield* icons.replace(null);

      assert.equal(yield* SubscriptionRef.get(icons.current), null);
      assert.equal(Option.isNone(yield* icons.find(replacedId)), true);
    }).pipe(Effect.provide(TestIconStore)),
  ),
);

test(
  "replaces the icon only while it is still the one the caller expected",
  testEffect(() =>
    Effect.gen(function* () {
      const icons = yield* ProviderIconStore;

      const storedBytes = (id: string) =>
        icons
          .find(id)
          .pipe(Effect.map(Option.match({ onNone: () => null, onSome: ({ data }) => data })));

      const beforeUpload = yield* SubscriptionRef.get(icons.current);

      yield* icons.replace(uploadedIcon(1));

      const uploaded = yield* SubscriptionRef.get(icons.current);

      yield* icons.replaceIfCurrent(beforeUpload, storedIcon("provider", 2));

      assert.deepEqual(yield* SubscriptionRef.get(icons.current), uploaded);
      assert.deepEqual(yield* storedBytes(uploaded?.id ?? ""), Uint8Array.of(1));

      yield* icons.replaceIfCurrent(uploaded, storedIcon("provider", 3));

      const replaced = yield* SubscriptionRef.get(icons.current);

      assert.equal(replaced?.source, "provider");
      assert.deepEqual(yield* storedBytes(replaced?.id ?? ""), Uint8Array.of(3));
    }).pipe(Effect.provide(TestIconStore)),
  ),
);
