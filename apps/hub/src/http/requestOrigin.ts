import { Option } from "effect";
import { Headers } from "effect/http";

import { requestHost } from "./serveSocket.ts";

import type { HttpServerRequest } from "effect/http";

export function isHttps(request: HttpServerRequest.HttpServerRequest): boolean {
  return Option.contains(Headers.get(request.headers, "x-forwarded-proto"), "https");
}

export function requestOrigin(request: HttpServerRequest.HttpServerRequest): string {
  return requestHost(request).pipe(
    Option.map((host) => `${isHttps(request) ? "https" : "http"}://${host}`),
    Option.getOrElse(() => ""),
  );
}
