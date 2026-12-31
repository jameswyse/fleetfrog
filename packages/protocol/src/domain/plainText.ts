import { Schema } from "effect";

export const plainText = Schema.isPattern(/^[^\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]+$/u);
