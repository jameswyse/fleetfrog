import { Duration, Schema } from "effect";

export class ConnectionFailure extends Schema.TaggedError<
  ConnectionFailure,
  { readonly brand: unique symbol }
>()("ConnectionFailure", {
  reason: Schema.Literals(["TokenRejected", "RateLimited", "Unavailable"]),
  message: Schema.String,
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

export const unavailable = (message: string) =>
  new ConnectionFailure({ reason: "Unavailable", message, wait: Duration.zero });
