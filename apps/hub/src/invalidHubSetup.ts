import { Effect, Runtime, Schema } from "effect";

export class InvalidHubSetup extends Schema.TaggedError<
  InvalidHubSetup,
  { readonly brand: unique symbol }
>()("InvalidHubSetup", {
  message: Schema.String,
}) {
  override readonly [Runtime.errorReported] = false;
}

export const explain = (message: string) => () => Effect.fail(new InvalidHubSetup({ message }));
