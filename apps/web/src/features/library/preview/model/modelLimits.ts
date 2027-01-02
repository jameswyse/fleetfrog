import { Schema } from "effect";

export const largestModel = 150_000_000;
export const largestUnpacked = 400_000_000;
export const mostTriangles = 20_000_000;

export class ModelTooLarge extends Schema.TaggedError<
  ModelTooLarge,
  { readonly brand: unique symbol }
>()("ModelTooLarge", {}) {}
