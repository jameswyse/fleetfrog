import { Context, Schema } from "effect";
import { UiSchema } from "effect/ui";

import type { Effect, Stream } from "effect";

import type { LibraryVersion } from "@fleetfrog/protocol/library/libraryItem";

export const HostUpdate = UiSchema.TaggedEnum({
  ChangedHost: {
    tool: Schema.NullOr(Schema.String),
    filled: Schema.Boolean,
    canFill: Schema.Boolean,
  },
  GaveResult: { result: Schema.Unknown },
  StoppedTool: {},
});
export type HostUpdate = typeof HostUpdate.Type;

export class HostRefused extends Schema.TaggedError<
  HostRefused,
  { readonly brand: unique symbol }
>()("HostRefused", {}) {}

export class ChatHost extends Context.Service<
  ChatHost,
  {
    readonly updates: Stream.Stream<HostUpdate>;
    readonly callTool: (
      name: string,
      version: LibraryVersion,
    ) => Effect.Effect<unknown, HostRefused>;
    readonly fillScreen: (filled: boolean) => Effect.Effect<void>;
    readonly setHeight: (height: number) => Effect.Effect<void>;
    readonly growTo: (height: number) => Effect.Effect<void>;
  }
>()("web/ChatHost") {}
