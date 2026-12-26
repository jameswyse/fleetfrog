import { createHash } from "node:crypto";

import { Effect, Option } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { hubHeader, hubReady } from "@fleetfrog/protocol/dashboard/hubHeader";
import { savedPagesPath } from "@fleetfrog/protocol/library/savedPage";

import { requestOrigin } from "./requestOrigin.ts";

export function inlineScriptHashes(html: string): ReadonlyArray<string> {
  return [...html.matchAll(/<script(\s[^>]*)?>([\s\S]*?)<\/script(?:[\s/][^>]*)?>/giu)].flatMap(
    ([, attributes = "", body = ""]) =>
      /\bsrc\s*=/iu.test(attributes)
        ? []
        : [`'sha256-${createHash("sha256").update(body, "utf8").digest("base64")}'`],
  );
}

function contentSecurityPolicy(origin: Option.Option<string>, scriptHashes: ReadonlyArray<string>) {
  const sockets = origin.pipe(
    Option.map((value) => new URL(value).host),
    Option.map((host) => ` ws://${host} wss://${host}`),
    Option.getOrElse(() => ""),
  );

  const pages = origin.pipe(
    Option.map((value) => `${value}${savedPagesPath}/`),
    Option.getOrElse(() => "'none'"),
  );

  return [
    "default-src 'self'",
    ["script-src 'self'", ...scriptHashes].join(" "),
    "style-src 'self'",
    "style-src-attr 'unsafe-inline'",
    "img-src 'self' data: https: http:",
    `connect-src 'self'${sockets}`,
    `frame-src ${pages}`,
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

export function securityHeaders(options: { readonly scriptHashes: ReadonlyArray<string> }) {
  return HttpRouter.middleware(
    (httpEffect) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const response = yield* httpEffect;

        return HttpServerResponse.setHeaders(response, {
          [hubHeader]: hubReady,
          "content-security-policy":
            response.headers["content-security-policy"] ??
            contentSecurityPolicy(requestOrigin(request), options.scriptHashes),
          "x-content-type-options": "nosniff",
          "x-frame-options": response.headers["x-frame-options"] ?? "DENY",
          "referrer-policy": response.headers["referrer-policy"] ?? "same-origin",
          "cross-origin-opener-policy": "same-origin",
        });
      }),
    { global: true },
  );
}
