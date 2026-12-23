import { Option } from "effect";

import { mcpPath } from "@fleetfrog/protocol/dashboard/clientApi";

import { requestOrigin } from "../http/requestOrigin.ts";

import type { HttpServerRequest } from "effect/http";

export function mcpResource(request: HttpServerRequest.HttpServerRequest): string | null {
  return requestOrigin(request).pipe(
    Option.map((origin) => origin + mcpPath),
    Option.getOrNull,
  );
}
