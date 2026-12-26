import { Schema } from "effect";

export const replyName = (_known: Schema.Schema<string>) => Schema.NonEmptyString;
