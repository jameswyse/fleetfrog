import { lookup, type LookupAddress } from "node:dns";
import { get } from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";

import { Context, Effect, Option, Schema } from "effect";

import { RegisteredClient } from "./registeredClient.ts";

import type { IncomingMessage } from "node:http";

const special = new BlockList();

for (const [address, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.31.196.0", 24],
  ["192.52.193.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["192.175.48.0", 24],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["2620:4f:8000::", 48],
  ["3fff::", 20],
] as const) {
  special.addSubnet(address, prefix, isIP(address) === 4 ? "ipv4" : "ipv6");
}

const globalUnicast = new BlockList();
globalUnicast.addSubnet("2000::", 3, "ipv6");

export function publicAddress(address: string) {
  switch (isIP(address)) {
    case 4:
      return !special.check(address, "ipv4");
    case 6:
      return globalUnicast.check(address, "ipv6") && !special.check(address, "ipv6");
    default:
      return false;
  }
}

type Resolve = (
  host: string,
  reply: (error: NodeJS.ErrnoException | null, addresses: LookupAddress[]) => void,
) => void;

export const publicLookup =
  (resolve: Resolve): LookupFunction =>
  (host, options, done) => {
    resolve(host, (error, addresses) => {
      if (error) {
        done(error, []);

        return;
      }

      const first = addresses[0];

      if (!first || !addresses.every(({ address }) => publicAddress(address))) {
        done(new Error("No public address"), []);

        return;
      }

      if (options.all) {
        done(null, addresses);
      } else {
        done(null, first.address, first.family);
      }
    });
  };

export function metadataUrl(id: string) {
  if (
    id.length > 4096 ||
    !/^https:\/\/[^/?#@]+\//iu.test(id) ||
    /[\s\\#]|\/(?:\.|%2e){1,2}(?:[/?]|$)/iu.test(id) ||
    !URL.canParse(id)
  ) {
    return null;
  }

  const url = new URL(id);
  const host = url.hostname.replace(/^\[|\]$/gu, "");

  return url.pathname === "/" || (isIP(host) && !publicAddress(host)) ? null : url;
}

const lookupForConnection = publicLookup((host, reply) => lookup(host, { all: true }, reply));
const limit = 16 * 1024;

const requestDocument = (
  url: URL,
  signal: AbortSignal,
  receive: (response: IncomingMessage) => void,
  reject: () => void,
) => {
  get(
    url,
    { agent: false, signal, lookup: lookupForConnection, headers: { accept: "application/json" } },
    receive,
  ).on("error", reject);
};

export const RequestDocument = Context.Reference<typeof requestDocument>(
  "fleetfrog/RequestDocument",
  {
    defaultValue: () => requestDocument,
  },
);

const download = (url: URL, request: typeof requestDocument) =>
  Effect.callback<string | null>((resume, signal) => {
    const reject = () => resume(Effect.succeed(null));

    request(
      url,
      signal,
      (response) => {
        const type = response.headers["content-type"]?.split(";")[0]?.trim();

        if (
          response.statusCode !== 200 ||
          !type ||
          !/^application\/(?:[\w.+-]+\+)?json$/iu.test(type)
        ) {
          response.destroy();
          reject();

          return;
        }

        const chunks: Buffer[] = [];
        let size = 0;

        response.on("error", reject);
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;

          if (size > limit) {
            response.destroy();
            reject();

            return;
          }

          chunks.push(chunk);
        });
        response.on("end", () => resume(Effect.succeed(Buffer.concat(chunks).toString("utf8"))));
      },
      reject,
    );
  }).pipe(Effect.timeoutOrElse({ duration: "3 seconds", orElse: () => Effect.succeed(null) }));

const decode = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      ...RegisteredClient.fields,
      client_id: Schema.String,
      token_endpoint_auth_method: Schema.optionalKey(Schema.String),
      token_endpoint_auth_methods_supported: Schema.optionalKey(Schema.Array(Schema.String)),
      client_secret: Schema.optionalKey(Schema.Never),
      client_secret_expires_at: Schema.optionalKey(Schema.Never),
    }),
  ),
);

export const readMetadata = Effect.fnUntraced(function* (id: string) {
  const url = metadataUrl(id);

  if (!url) {
    return Option.none();
  }

  return decode(yield* download(url, yield* RequestDocument)).pipe(
    Option.filter((client) => {
      const methods = client.token_endpoint_auth_methods_supported ?? [
        client.token_endpoint_auth_method ?? "none",
      ];

      return client.client_id === id && methods.includes("none");
    }),
  );
});
