import { HttpMiddleware, HttpRouter } from "effect/http";

const compressibleTypes = new Set([
  "application/x-ndjson",
  "image/svg+xml",
  "text/css",
  "text/html",
  "text/javascript",
]);

function compressible(contentType: string) {
  return compressibleTypes.has(contentType.split(";")[0] ?? "");
}

export const CompressedResponses = HttpRouter.middleware(
  HttpMiddleware.compression({ compressible }),
  { global: true },
);
