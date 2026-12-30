import { ConfigProvider, Effect } from "effect";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { privateLookup, traceEndpoint } from "./traceEndpoint.ts";

const config = (url: string, extra: Record<string, string> = {}) =>
  traceEndpoint.pipe(
    Effect.provide(
      ConfigProvider.layer(
        ConfigProvider.fromUnknown({
          OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: url,
          ...extra,
        }),
      ),
    ),
  );

test(
  "a blank receiver leaves tracing unconfigured",
  liveEffect(() =>
    Effect.gen(function* () {
      for (const blank of ["", "  "]) {
        assert.equal((yield* config(blank)).url, null);
      }
    }),
  ),
);

test(
  "a blank viewer leaves the receiver available without a viewer link",
  liveEffect(() =>
    Effect.gen(function* () {
      const endpoint = "https://example.com/v1/traces";

      for (const blank of ["", "  "]) {
        const settings = yield* config(endpoint, { FLEETFROG_TRACE_VIEWER_URL: blank });
        assert.equal(settings.url?.href, endpoint);
        assert.equal(settings.viewer, null);
      }
    }),
  ),
);

test(
  "only HTTPS can send traces to public addresses",
  liveEffect(() =>
    Effect.gen(function* () {
      for (const url of [
        "https://example.com/v1/traces",
        "http://receiver.invalid:4318/v1/traces",
        "http://127.0.0.2:4318/v1/traces",
        "http://[::1]/v1/traces",
        "http://[fd01::1]/v1/traces",
        "http://10.0.0.1/v1/traces",
        "http://172.31.255.254/v1/traces",
        "http://192.168.1.1/v1/traces",
      ]) {
        assert.equal((yield* config(url)).url?.href, url);
      }

      for (const url of [
        "private-input",
        "https://user:private-token@example.com/v1/traces",
        "https://example.com/v1/traces?key=private-value",
        "https://example.com/#private-value",
        "file:///private-file",
        "http://127.0.0.1:0/",
        "http://8.8.8.8/",
        "http://[::ffff:8.8.8.8]/",
        "http://172.32.0.1/",
        "http://169.254.169.254/",
        "http://[2606:4700:4700::1111]/",
      ]) {
        const error = yield* Effect.flip(config(url));
        assert.equal(error._tag, "InvalidHubSetup");
        assert(error._tag === "InvalidHubSetup");
        assert.contains(error.message, "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT");
        assert.notContains(error.message, "private-");
      }

      const endpoint = "http://127.0.0.1:4318/v1/traces";

      for (const viewer of [
        "https://Grafana.example.test:443/explore?left=%7B%22x%22%3A1%7D&orgId=1",
        "http://grafana.example.test:3000/explore?left=a+b",
      ]) {
        assert.equal(
          (yield* config(endpoint, { FLEETFROG_TRACE_VIEWER_URL: viewer })).viewer,
          viewer,
        );
      }

      for (const viewer of [
        "javascript:alert(1)",
        "file:///private-viewer",
        "https://user:private-token@example.org/",
      ]) {
        const error = yield* Effect.flip(config(endpoint, { FLEETFROG_TRACE_VIEWER_URL: viewer }));
        assert.equal(error._tag, "InvalidHubSetup");
        assert.notContains(error.message, "private-");
      }

      assert.equal(
        (yield* Effect.flip(config(endpoint, { FLEETFROG_TRACE_PORT: "14318" })))._tag,
        "InvalidHubSetup",
      );
    }),
  ),
);

test("checks every address on each new HTTP connection", () => {
  const addresses = [{ address: "10.0.0.1", family: 4 }];
  const lookup = privateLookup((_, reply) => reply(null, addresses));
  let calls = 0;
  lookup("traces", { all: true }, (error, result) => {
    calls++;
    assert.equal(error, null);
    assert.deepEqual(result, addresses);
  });

  addresses.push({ address: "8.8.8.8", family: 4 });

  lookup("traces", { all: true }, (error, result) => {
    calls++;
    assert(error);
    assert.deepEqual(result, []);
  });
  assert.equal(calls, 2);
});
