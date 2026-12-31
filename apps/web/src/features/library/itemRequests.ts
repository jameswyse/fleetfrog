import { Effect, Schema } from "effect";
import { Command } from "effect/ui";

import { copyText } from "#/ui/copyText.ts";
import { notice } from "#/ui/notice.ts";

export const ItemResult = Schema.Struct({
  done: Schema.String,
  problem: Schema.NullOr(Schema.String),
});
export type ItemResult = typeof ItemResult.Type;

const itemNotice = notice("library-item");

export const announceResult = ({ done, problem }: ItemResult) =>
  problem === null ? itemNotice.confirmed(done) : itemNotice.failed(problem);

export const copyItemLink = Command.make(
  "Library/copyItemLink",
  { args: { href: Schema.String } },
  Effect.fnUntraced(function* ({ href }): Effect.fn.Return<ItemResult> {
    const address = new URL(href, globalThis.location.origin).href;
    const copied = yield* copyText(address);

    return {
      done: "Copied link",
      problem: copied ? null : `Couldn't copy. The link is ${address}`,
    };
  }),
);
