import { Duration, Schema } from "effect";

import type { Headers } from "effect/http";

export class ConnectionFailure extends Schema.TaggedError<
  ConnectionFailure,
  { readonly brand: unique symbol }
>()("ConnectionFailure", {
  reason: Schema.Literals(["TokenRejected", "RateLimited", "Unavailable"]),
  message: Schema.String,
  status: Schema.optionalKey(Schema.Int),
  wait: Schema.Duration,
}) {}

export const tokenRejected = (message: string) =>
  new ConnectionFailure({ reason: "TokenRejected", message, wait: Duration.zero });

export const rateLimited = (service: string, wait: Duration.Duration) =>
  new ConnectionFailure({
    reason: "RateLimited",
    message: `${service} asked the hub to wait before it reads any more.`,
    wait,
  });

export function rateLimitedBy(service: string, headers: Headers.Headers) {
  const seconds = Number(headers["retry-after"]);

  return rateLimited(service, seconds > 0 ? Duration.seconds(seconds) : Duration.minutes(1));
}

export const unavailable = (message: string, status?: number) =>
  new ConnectionFailure({
    reason: "Unavailable",
    message,
    wait: Duration.zero,
    ...(status !== undefined && { status }),
  });
