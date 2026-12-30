import { lookup, type LookupAddress } from "node:dns";
import { BlockList, isIP, type LookupFunction } from "node:net";

import { Config, Effect, Redacted } from "effect";

import { InvalidHubSetup } from "./invalidHubSetup.ts";

const local = new BlockList();
local.addSubnet("127.0.0.0", 8);
local.addSubnet("10.0.0.0", 8);
local.addSubnet("172.16.0.0", 12);
local.addSubnet("192.168.0.0", 16);
local.addAddress("::1", "ipv6");
local.addSubnet("fc00::", 7, "ipv6");

function privateAddress(address: string) {
  return local.check(address, isIP(address) === 6 ? "ipv6" : "ipv4");
}

const privateOnly =
  "Use HTTPS for OTEL_EXPORTER_OTLP_TRACES_ENDPOINT or choose a private or loopback address for HTTP.";

type Resolve = (
  host: string,
  reply: (error: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void,
) => void;

export const privateLookup =
  (resolve: Resolve): LookupFunction =>
  (host, options, done) => {
    resolve(host, (error, addresses) => {
      const first = !error && addresses[0];

      if (error || !first || !addresses.every(({ address }) => privateAddress(address))) {
        done(new Error(privateOnly), []);
      } else if (options.all) {
        done(null, addresses);
      } else {
        done(null, first.address, first.family);
      }
    });
  };

const lookupPrivate = privateLookup((host, reply) => lookup(host, { all: true }, reply));

const invalid = (message: string) => Effect.fail(new InvalidHubSetup({ message }));

const endpointName = "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT";
const viewerName = "FLEETFROG_TRACE_VIEWER_URL";

const readUrl = Effect.fnUntraced(function* (name: string) {
  const secret = yield* Config.Redacted(name).pipe(Config.withDefault(null));
  const value = secret === null ? "" : Redacted.value(secret);

  if (value.trim() === "") {
    return null;
  }

  const url = URL.parse(value);

  if (
    !url ||
    !/^https?:\/\/[^/]/i.test(value) ||
    url.username ||
    url.password ||
    /[#\\\s]/.test(value) ||
    (name === endpointName && value.includes("?")) ||
    url.port === "0"
  ) {
    return yield* invalid(
      name === viewerName
        ? `Set ${name} to an HTTP or HTTPS URL without credentials or a fragment.`
        : `Set ${name} to an HTTP or HTTPS URL without credentials, a query or a fragment.`,
    );
  }

  if (name === viewerName || url.protocol === "https:") {
    return { url, value };
  }

  const host = url.hostname.replace(/^\[|\]$/g, "");

  if (isIP(host)) {
    if (!privateAddress(host)) {
      return yield* invalid(
        `Use HTTPS for ${name} or choose a private or loopback IP address for HTTP.`,
      );
    }
  } else {
    yield* Effect.callback<void, InvalidHubSetup>((resume) => {
      lookup(host, { all: true }, (error, addresses) => {
        const unsafe = !error && addresses.some(({ address }) => !privateAddress(address));
        resume(unsafe ? invalid(privateOnly) : Effect.void);
      });
    });
  }

  return { url, value };
});

export const traceEndpoint = Effect.gen(function* () {
  const port = yield* Config.Port("FLEETFROG_TRACE_PORT").pipe(Config.withDefault(null));
  const receiver = yield* readUrl(endpointName);
  const viewer = yield* readUrl(viewerName);

  if (port !== null && receiver !== null) {
    return yield* invalid(
      "Unset FLEETFROG_TRACE_PORT before configuring OTEL_EXPORTER_OTLP_TRACES_ENDPOINT.",
    );
  }

  const url =
    port === null ? (receiver?.url ?? null) : new URL(`http://127.0.0.1:${port}/v1/traces`);

  return {
    url,
    local: port !== null,
    viewer: viewer?.value ?? null,
    lookup: url?.protocol === "http:" ? lookupPrivate : undefined,
  };
});
