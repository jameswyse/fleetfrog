import { Effect, Layer, Option, Schema, Stream, SubscriptionRef } from "effect";
import { FetchHttpClient, HttpClient, HttpClientResponse, type HttpClientError } from "effect/http";

import { AuthSettingsStore } from "./authSettingsStore.ts";
import { iconType, maximumIconBytes, ProviderIconStore } from "./providerIconStore.ts";

import type { ByteSize } from "effect";

class TooLarge extends Schema.TaggedError<TooLarge, { readonly brand: unique symbol }>()(
  "TooLarge",
  {},
) {}

const linkTag = /<link\b[^<>]*>/giu;

function attribute(tag: string, name: string) {
  const match = new RegExp(
    `\\b${RegExp.escape(name)}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`,
    "iu",
  ).exec(tag);

  return match?.[1] ?? match?.[2] ?? match?.[3];
}

function iconLinks(html: string, page: URL) {
  const links = [...html.matchAll(linkTag)].flatMap(([tag]) => {
    const rel = attribute(tag, "rel")?.toLowerCase().split(/\s+/u) ?? [];
    const href = attribute(tag, "href");

    return href !== undefined &&
      rel.some((word) => word.includes("icon")) &&
      URL.canParse(href, page)
      ? [{ url: new URL(href, page), home: rel.includes("apple-touch-icon") }]
      : [];
  });

  return [...links.filter(({ home }) => home), ...links.filter(({ home }) => !home)].map(
    ({ url }) => url,
  );
}

const maximumCandidates = 5;

const download = Effect.fnUntraced(
  function* (url: URL, limit: ByteSize.Input) {
    const client = HttpClient.withScope(yield* HttpClient.HttpClient);

    const response = yield* client
      .get(url.href)
      .pipe(Effect.flatMap(HttpClientResponse.filterStatusOk));

    const data = yield* response.stream.pipe(
      Stream.limitBytes<HttpClientError.HttpClientError | TooLarge, never>(limit, () =>
        Stream.fail(new TooLarge()),
      ),
      Stream.mkUint8Array,
    );

    return { data, url: new URL(response.url) };
  },
  Effect.scoped,
  Effect.timeout("5 seconds"),
);

const downloadIcon = Effect.fnUntraced(function* (url: URL) {
  const { data } = yield* download(url, maximumIconBytes);
  const mediaType = yield* Effect.fromNullishOr(iconType(data));

  return { data, mediaType };
});

export const fetchProviderIcon = Effect.fn("fetchProviderIcon")(
  function* (issuerUrl: string) {
    const site = new URL("/", issuerUrl);

    const linked = yield* download(site, "1 MiB").pipe(
      Effect.map(({ data, url }) => iconLinks(new TextDecoder().decode(data), url)),
      Effect.option,
    );

    return yield* Effect.firstSuccessOf(
      [
        ...Option.getOrElse(linked, () => []).slice(0, maximumCandidates - 1),
        new URL("/favicon.ico", site),
      ].map(downloadIcon),
    ).pipe(Effect.option);
  },
  Effect.provide([
    FetchHttpClient.layer,
    Layer.succeed(HttpClient.TracerPropagationEnabled, false),
  ]),
);

export const useProviderIcon = Effect.fnUntraced(function* (issuerUrl: string, force = false) {
  const buttonIcon = yield* ProviderIconStore;
  const auth = yield* AuthSettingsStore;
  const replacing = yield* SubscriptionRef.get(buttonIcon.current);

  if (!force && replacing?.source === "uploaded") {
    return;
  }

  const found = yield* fetchProviderIcon(issuerUrl);
  const saved = yield* auth.current;

  if (saved.oidc?.issuerUrl !== issuerUrl) {
    return;
  }

  yield* buttonIcon.replaceIfCurrent(
    replacing,
    Option.match(found, {
      onNone: () => null,
      onSome: ({ data, mediaType }) => ({ data, mediaType, source: "provider" as const }),
    }),
  );
});
