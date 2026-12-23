import { Schema } from "effect";

export const isStorableText = Schema.makeFilter(
  (value: string) => value.isWellFormed() && !value.includes("\0"),
  { expected: "text without null characters" },
);
