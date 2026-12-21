import type { Usage } from "@fleetfrog/protocol/domain/history";

type Response = NonNullable<Usage["claude"]> & {
  request: Usage["request"];
  models: Set<string>;
  reports: number;
};

function maximum(left: number | null, right: number | null) {
  if (left === null) {
    return right;
  }

  return right === null ? left : Math.max(left, right);
}

function inputTokens({ uncached, cached, cacheWrite }: NonNullable<Usage["claude"]>) {
  const input = (uncached ?? 0) + (cached ?? 0) + (cacheWrite ?? 0);

  return Number.isSafeInteger(input) ? input : null;
}

export function claudeResponses(blocks: readonly Usage[]) {
  const responses = new Map<string, Response>();
  let unresolved = 0;

  for (const { model, request, claude } of blocks) {
    if (!claude) {
      unresolved++;
      continue;
    }

    const { message, advisor, uncached, cached, cacheWrite, output, reasoning } = claude;

    if (
      (!message && !request) ||
      inputTokens(claude) === null ||
      (output !== null && reasoning !== null && reasoning > output) ||
      [uncached, cached, cacheWrite, output, reasoning].every((count) => count === null)
    ) {
      unresolved++;
      continue;
    }

    const key = JSON.stringify([message, request, advisor]);
    const prior = responses.get(key);
    const models = prior?.models ?? new Set<string>();

    if (model !== null) {
      models.add(model);
    }

    responses.set(
      key,
      prior
        ? {
            ...prior,
            reports: prior.reports + 1,
            uncached: maximum(uncached, prior.uncached),
            cached: maximum(cached, prior.cached),
            cacheWrite: maximum(cacheWrite, prior.cacheWrite),
            output: maximum(output, prior.output),
            reasoning: maximum(reasoning, prior.reasoning),
          }
        : { ...claude, request, models, reports: 1 },
    );
  }

  const partialKeys = new Set<string>();
  const charges = [];

  for (const [key, response] of responses) {
    const { message, request, advisor, models, reports, uncached, cached, output, reasoning } =
      response;

    const input = inputTokens(response);

    if (
      input === null ||
      uncached === null ||
      output === null ||
      (reasoning !== null && reasoning > output)
    ) {
      unresolved += reports;
      continue;
    }

    if (message && request) {
      partialKeys.add(JSON.stringify([message, null, advisor]));
      partialKeys.add(JSON.stringify([null, request, advisor]));
    }

    charges.push({
      request: key,
      model: models.size === 1 ? (models.values().next().value ?? null) : null,
      total: null,
      last: { input, cached, output, reasoning },
      reports,
    });
  }

  const observations = charges.filter(({ request, reports }) => {
    if (!partialKeys.has(request)) {
      return true;
    }

    unresolved += reports;

    return false;
  });

  return { observations, unresolved };
}
