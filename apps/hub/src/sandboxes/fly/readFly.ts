import { DateTime, Effect } from "effect";

import { giveUpAfter20Seconds } from "../../connections/callService.ts";
import { listSprites, type ListedSprite } from "./spritesApi.ts";

import type { SandboxReading } from "@fleetfrog/protocol/domain/sandbox";

const asleep: ReadonlySet<string> = new Set(["suspended", "warm", "cold"]);

const spendCents = (sprite: ListedSprite) => sprite.spend_limit?.month_spend_cents ?? null;

function monthTotal(sprites: readonly ListedSprite[], readAt: DateTime.Utc) {
  if (sprites.length === 0) {
    return null;
  }

  let cents = 0;

  for (const sprite of sprites) {
    const spend = spendCents(sprite);

    if (spend === null) {
      return null;
    }

    cents += spend;
  }

  return { since: DateTime.startOf(readAt, "month"), dollars: cents / 100 };
}

function describe(sprite: ListedSprite) {
  const { id, name, config } = sprite;
  const cents = spendCents(sprite);

  return {
    id,
    name,
    vcpus: config?.max_cpus ?? null,
    memoryBytes: config?.max_ram_gb === undefined ? null : config.max_ram_gb * 1024 ** 3,
    ...(config?.max_disk_gb !== undefined && { diskLimitBytes: config.max_disk_gb * 1024 ** 3 }),
    startedWith: null,
    dollarsThisMonth: cents === null ? null : cents / 100,
  };
}

function stateOf({ status, stop_reason }: ListedSprite) {
  if (stop_reason?.reason === "spend_limit") {
    return "stopped by its spend limit";
  }

  return asleep.has(status) ? "asleep" : status;
}

const isRunning = ({ status }: ListedSprite) => status === "running";

const list = (token: string) => listSprites(token).pipe(giveUpAfter20Seconds("Fly.io"));

export const checkFlyToken = Effect.fn("Fly.checkToken")((token: string) =>
  Effect.asVoid(list(token)),
);

export const readFly = Effect.fn("Fly.read")(function* (token: string) {
  const readAt = yield* DateTime.now;
  const sprites = yield* list(token);

  return {
    readAt,
    awake: sprites.filter(isRunning).map((sprite) => ({
      ...describe(sprite),
      awakeSince: null,
      stops: sprite.config?.auto_idle === false ? { _tag: "OnlyWhenAsked" } : null,
      dollarsPerHour: null,
      usage: null,
      disk: null,
    })),
    notAwake: sprites
      .filter((sprite) => !isRunning(sprite))
      .map((sprite) => ({ ...describe(sprite), state: stateOf(sprite) })),
    ended: [],
    thisMonth: monthTotal(sprites, readAt),
  } satisfies SandboxReading;
});
