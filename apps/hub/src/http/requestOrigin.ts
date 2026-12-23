import { Option } from "effect";
import { Headers } from "effect/http";

import { hostPattern, requestHost } from "./serveSocket.ts";

import type { HttpServerRequest } from "effect/http";

export function isHttps(request: HttpServerRequest.HttpServerRequest): boolean {
  return Option.contains(Headers.get(request.headers, "x-forwarded-proto"), "https");
}

export function requestOrigin(request: HttpServerRequest.HttpServerRequest): Option.Option<string> {
  return requestHost(request).pipe(
    Option.filter((host) => hostPattern.test(host)),
    Option.map((host) => `${isHttps(request) ? "https" : "http"}://${host}`),
    Option.filter((url) => URL.canParse(url)),
    Option.map((url) => new URL(url).origin),
  );
}
