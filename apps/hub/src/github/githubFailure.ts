import { Duration, Schema } from "effect";

export class GithubFailure extends Schema.TaggedError<
  GithubFailure,
  { readonly brand: unique symbol }
>()("GithubFailure", {
  reason: Schema.Literals(["TokenRejected", "RateLimited", "Unavailable"]),
  message: Schema.String,
  wait: Schema.Duration,
}) {}

export const tokenRejected = new GithubFailure({
  reason: "TokenRejected",
  message: "GitHub doesn't accept this token. It may have expired or been deleted.",
  wait: Duration.zero,
});

export const rateLimited = (wait: Duration.Duration) =>
  new GithubFailure({
    reason: "RateLimited",
    message: "GitHub asked the hub to wait before it reads any more.",
    wait,
  });

export const unavailable = (message: string) =>
  new GithubFailure({ reason: "Unavailable", message, wait: Duration.zero });
