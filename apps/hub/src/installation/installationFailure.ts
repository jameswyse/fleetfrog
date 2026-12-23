import { Runtime, Schema } from "effect";

export class InstallationFailure extends Schema.TaggedError<
  InstallationFailure,
  { readonly brand: unique symbol }
>()("InstallationFailure", {
  message: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override readonly [Runtime.errorReported] = false;
}
