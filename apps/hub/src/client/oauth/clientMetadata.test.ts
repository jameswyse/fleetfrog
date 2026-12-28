import { IncomingMessage } from "node:http";
import { Socket } from "node:net";

import { Effect, Fiber, Option } from "effect";
import { TestClock } from "effect/testing";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import {
  metadataUrl,
  publicAddress,
  publicLookup,
  readMetadata,
  RequestDocument,
} from "./clientMetadata.ts";
import { checkSignIn, reviewSignIn } from "./reviewSignIn.ts";

const client_id = "https://client.example.test/oauth/client.json";
const redirect = "http://127.0.0.1/callback";
const document = { client_id, client_name: "Notebook", redirect_uris: [redirect] };
const origin = "https://hub.example.test";

const input = {
  client_id,
  response_type: "code",
  redirect_uri: "http://127.0.0.1:8080/callback",
  code_challenge: "a".repeat(43),
  code_challenge_method: "S256",
  resource: origin + "/mcp",
};

function reply(body: string, status = 200, contentType = "application/json; charset=utf-8") {
  return Effect.provideService(RequestDocument, (url, _signal, receive) => {
    assert.equal(url.href, client_id);
    const response = new IncomingMessage(new Socket());
    response.statusCode = status;
    response.headers = {
      "content-type": contentType,
      location: "https://other.example.test/client.json",
    };
    receive(response);
    response.push(Buffer.from(body.slice(0, 32)));
    response.push(Buffer.from(body.slice(32)));
    response.push(null);
  });
}

test("metadata requests need a public HTTPS address and a document path", () => {
  assert.equal(metadataUrl(client_id)?.href, client_id);

  for (const id of [
    "http://client.example.test/client.json",
    "https://client.example.test/",
    "https://user@client.example.test/file",
    "https://client.example.test/file#part",
    "https://client.example.test/../file",
    "https://client.example.test/%2e%2e/file",
    "https://127.0.0.1/file",
    "https://[::1]/file",
    "https://[::ffff:192.168.0.1]/file",
    "https://169.254.1.1/file",
  ]) {
    assert.equal(metadataUrl(id), null);
  }

  for (const address of [
    "0.0.0.0",
    "10.1.1.1",
    "100.64.0.1",
    "127.0.0.1",
    "169.254.0.1",
    "172.16.0.1",
    "192.168.1.1",
    "198.18.0.1",
    "224.0.0.1",
    "::",
    "::1",
    "fe80::1",
    "fc00::1",
    "::ffff:10.0.0.1",
    "64:ff9b::1",
    "2002::1",
    "2001:db8::1",
  ]) {
    assert(!publicAddress(address));
  }

  assert(publicAddress("1.1.1.1"));
  assert(publicAddress("2606:4700:4700::1111"));
});

test(
  "the approval uses the published name and registered loopback path",
  testEffect(() =>
    Effect.gen(function* () {
      assert.match(yield* reviewSignIn(input, origin), {
        _tag: "Ready",
        name: "Notebook",
        destination: { _tag: "ThisDevice", host: "127.0.0.1:8080" },
      });
      assert.deepEqual(
        yield* reviewSignIn({ ...input, redirect_uri: redirect + "/other" }, origin),
        { _tag: "Invalid" },
      );
    }).pipe(reply(JSON.stringify(document))),
  ),
);

test(
  "only matching public clients with complete metadata can sign in",
  testEffect(() =>
    Effect.gen(function* () {
      for (const changes of [
        { client_id: "https://client.example.test:443/oauth/client.json" },
        { client_name: undefined },
        { redirect_uris: [] },
        { redirect_uris: ["http://client.example.test/callback"] },
        { client_secret: "fixture" },
        { token_endpoint_auth_method: "private_key_jwt" },
        { token_endpoint_auth_methods_supported: ["private_key_jwt"] },
        {
          token_endpoint_auth_method: "none",
          token_endpoint_auth_methods_supported: ["client_secret_basic"],
        },
      ]) {
        assert(
          Option.isNone(
            yield* readMetadata(client_id).pipe(reply(JSON.stringify({ ...document, ...changes }))),
          ),
        );
      }

      const supported = {
        ...document,
        token_endpoint_auth_methods_supported: ["private_key_jwt", "none"],
      };

      assert(Option.isSome(yield* readMetadata(client_id).pipe(reply(JSON.stringify(supported)))));
    }),
  ),
);

test(
  "a client that prefers signed requests can also offer sign-in without authentication",
  testEffect(() =>
    Effect.gen(function* () {
      const metadata = {
        ...document,
        token_endpoint_auth_method: "private_key_jwt",
        token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
      };

      assert.match(yield* reviewSignIn(input, origin).pipe(reply(JSON.stringify(metadata))), {
        _tag: "Ready",
      });
    }),
  ),
);

test(
  "metadata downloads reject redirects, non-JSON replies and oversized bodies",
  testEffect(() =>
    Effect.gen(function* () {
      const body = JSON.stringify(document);

      for (const response of [
        reply(body, 302),
        reply(body, 404),
        reply(body, 200, "text/html"),
        reply("{"),
        reply(body + " ".repeat(16 * 1024)),
      ]) {
        assert(Option.isNone(yield* readMetadata(client_id).pipe(response)));
      }
    }),
  ),
);

test(
  "the deadline aborts a stalled metadata download",
  testEffect(() =>
    Effect.gen(function* () {
      let aborted = false;

      const task = yield* readMetadata(client_id).pipe(
        Effect.provideService(RequestDocument, (_url, signal) => {
          signal.addEventListener("abort", () => {
            aborted = true;
          });
        }),
        Effect.forkChild,
      );

      yield* TestClock.adjust("3 seconds");
      assert(Option.isNone(yield* Fiber.join(task)));
      assert(aborted);
    }),
  ),
);

test("each connection gets only the public addresses from a single lookup", () => {
  const first = { address: "1.1.1.1", family: 4 };
  const second = { address: "2606:4700:4700::1111", family: 6 };
  const internal = { address: "192.168.1.1", family: 4 };
  const replies = [[first, second], [internal], [first, internal], [second]];
  const host = "client.example.test";

  const lookup = publicLookup((name, answer) => {
    assert.equal(name, host);
    answer(null, replies.shift() ?? []);
  });

  const results: unknown[] = [];

  for (const all of [true, true, true, false]) {
    lookup(host, { all }, (error, addresses, family) => {
      results.push(error ? null : [addresses, family]);
    });
  }

  assert.deepEqual(results, [[[first, second], undefined], null, null, [second.address, 6]]);
});

test(
  "approval needs the same published name the person reviewed",
  testEffect(() =>
    Effect.gen(function* () {
      assert.equal(yield* checkSignIn(input, { reviewedName: "Other" }), null);
      assert.equal(yield* checkSignIn(input, { reviewedName: undefined }), null);
      assert.match(yield* checkSignIn(input, { reviewedName: document.client_name }), {
        name: document.client_name,
      });
    }).pipe(reply(JSON.stringify(document))),
  ),
);
