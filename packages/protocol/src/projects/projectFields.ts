import { Schema } from "effect";

export const Id = Schema.String.check(Schema.isUUID(), Schema.isLowercased());
export const Revision = Schema.Int.check(Schema.isGreaterThan(0));
export const nameLimit = 100;
export const Name = Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(nameLimit));

export const link = {
  linkId: Id,
  key: Schema.String.check(
    Schema.isPattern(/^(?:remote|root):[\s\S]+$/u, {
      expected: "a repository key from list, such as remote:github.com/acme/shop",
    }),
    Schema.isMaxLength(2048),
  ),
  title: Schema.optionalKey(Schema.Trim.check(Schema.isMaxLength(100))),
  purpose: Schema.Trim.check(Schema.isMaxLength(100)),
};
