import { listedPrices, promptSteps } from "@fleetfrog/protocol/domain/modelPrices";

import type { Speed } from "@fleetfrog/protocol/domain/history";
import type { ListedPrice } from "@fleetfrog/protocol/domain/modelPrices";

const usualCacheWriteFactor = 1.25;
const hourCacheWriteFactor = 2;

export function promptStep(tokens: number) {
  return promptSteps.find((step) => tokens > step) ?? 0;
}

function ratesFor(model: string, price: ListedPrice) {
  const speeds: ReadonlyArray<readonly [Speed, number | undefined]> = [
    ["standard", 1],
    ["fast", price.fast],
    ["ultrafast", price.ultrafast],
  ];

  return speeds.flatMap(([speed, factor]) =>
    factor === undefined
      ? []
      : [0, ...promptSteps].flatMap((promptOver) => {
          const long = price.long && promptOver >= price.long.over ? price.long : null;

          if (speed !== "standard" && long?.standardOnly) {
            return [];
          }

          const input = price.input * factor * (long?.input ?? 1);

          return {
            model,
            speed,
            factor,
            promptOver,
            input,
            cacheRead: price.cacheRead * factor * (long?.input ?? 1),
            cacheWrite: price.unpricedCacheWrites
              ? null
              : input * (price.cacheWriteFactor ?? usualCacheWriteFactor),
            cacheWriteHour: price.unpricedCacheWrites ? null : input * hourCacheWriteFactor,
            output: price.output * factor * (long?.output ?? 1),
          };
        }),
  );
}

export const rates = Object.entries(listedPrices).flatMap(([model, price]) =>
  ratesFor(model, price),
);
