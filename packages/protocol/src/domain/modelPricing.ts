import { undatedModel } from "./modelPrices.ts";

import type { UsageGroup } from "./usage.ts";

type ModelUsage = Pick<UsageGroup, "id" | "cost" | "unpriced">;

export function unpricedModels(models: ReadonlyArray<ModelUsage>) {
  const found = new Map<string | null, { tokens: number; partly: boolean }>();

  for (const { id, cost, unpriced } of models) {
    const model = id === null ? null : undatedModel(id);
    const { tokens = 0, partly = false } = found.get(model) ?? {};

    found.set(model, { tokens: tokens + unpriced, partly: partly || cost !== null });
  }

  return [...found]
    .flatMap(([model, usage]) => (usage.tokens > 0 ? [{ model, ...usage }] : []))
    .toSorted((left, right) => right.tokens - left.tokens);
}
