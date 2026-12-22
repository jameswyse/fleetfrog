import { Schema } from "effect";

export const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

export const Amount = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));
