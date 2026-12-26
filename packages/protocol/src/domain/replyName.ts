import { Schema } from "effect";

export const replyName = <S extends Schema.Schema<string>>(known: S) =>
  Schema.NonEmptyString.pipe(Schema.refine(Schema.is(known)), Schema.toType);
