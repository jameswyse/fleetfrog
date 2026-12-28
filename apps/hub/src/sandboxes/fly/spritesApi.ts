import { Effect, Schema } from "effect";
import { HttpClientRequest } from "effect/http";

import { askProvider } from "../askProvider.ts";

const sprites = "https://api.sprites.dev/v1/sprites";
const apiVersion = "2026-12-01";

const Listed = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  status: Schema.String,
  spend_limit: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        month_spend_cents: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
      }),
    ),
  ),
  stop_reason: Schema.optionalKey(
    Schema.NullOr(Schema.Struct({ reason: Schema.optionalKey(Schema.String) })),
  ),
  config: Schema.optionalKey(
    Schema.Struct({
      max_cpus: Schema.optionalKey(Schema.Finite),
      max_ram_gb: Schema.optionalKey(Schema.Finite),
      max_disk_gb: Schema.optionalKey(Schema.Finite),
      auto_idle: Schema.optionalKey(Schema.Unknown),
    }),
  ),
});
export type ListedSprite = typeof Listed.Type;

const SpritePage = Schema.Struct({
  sprites: Schema.Array(Listed),
  next_continuation_token: Schema.NullOr(Schema.String),
});

const readPage = Effect.fn("SpritesApi.readPage")((token: string, after: string | null) =>
  askProvider({
    provider: "fly",
    key: token,
    request: HttpClientRequest.get(sprites, {
      urlParams: { max_results: 500, ...(after !== null && { continuation_token: after }) },
      headers: { "sprites-api-version": apiVersion },
    }),
    answer: SpritePage,
    refusals: {
      401: "Fly.io doesn't accept this token. It may be incomplete, expired or revoked, so create a new one.",
      403: () =>
        Effect.succeed(
          "Fly.io doesn't let this token read Sprites. Create one with the read action for every Sprite.",
        ),
    },
  }),
);

export const listSprites = Effect.fnUntraced(function* (token: string) {
  const listed: Array<ListedSprite> = [];
  let after: string | null = null;

  do {
    const page: typeof SpritePage.Type = yield* readPage(token, after);
    listed.push(...page.sprites);
    after = page.next_continuation_token;
  } while (after !== null);

  return listed;
});
