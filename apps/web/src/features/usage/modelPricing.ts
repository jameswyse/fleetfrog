import { undatedModel, type SetPrices } from "@fleetfrog/protocol/domain/modelPrices";

import type { UsageGroup } from "@fleetfrog/protocol/domain/usage";

type ModelUsage = Pick<UsageGroup, "id" | "cost" | "unpriced">;

export function unpricedModels(models: ReadonlyArray<ModelUsage>) {
  const found = new Map<string | null, { tokens: number; partly: boolean }>();

  for (const { id, cost, unpriced } of models) {
    if (unpriced > 0) {
      const model = id === null ? null : undatedModel(id);
      const { tokens = 0, partly = false } = found.get(model) ?? {};

      found.set(model, { tokens: tokens + unpriced, partly: partly || cost !== null });
    }
  }

  return [...found]
    .map(([model, usage]) => ({ model, ...usage }))
    .toSorted((left, right) => right.tokens - left.tokens);
}

export function modelsAtSetPrices(models: ReadonlyArray<ModelUsage>, prices: SetPrices) {
  const used = new Set(models.flatMap(({ id }) => (id === null ? [] : [undatedModel(id)])));

  return prices.map(({ model }) => model).filter((model) => used.has(model));
}
