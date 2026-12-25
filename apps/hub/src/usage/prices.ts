import type { Speed } from "@fleetfrog/protocol/domain/history";

const promptSteps = [272_000, 200_000, 100_000] as const;

type PromptStep = (typeof promptSteps)[number];

interface ModelPrice {
  readonly input: number;
  readonly cacheRead: number;
  readonly output: number;
  readonly cacheWriteFactor?: number;
  readonly unpricedCacheWrites?: true;
  readonly fast?: number;
  readonly ultrafast?: number;
  readonly long?: {
    readonly over: PromptStep;
    readonly input: number;
    readonly output: number;
    readonly standardOnly?: true;
  };
}

const longGpt = { over: 272_000, input: 2, output: 1.5 } as const;
const longGpt5 = { ...longGpt, standardOnly: true } as const;

export const fireworksFlash = "accounts/fireworks/models/deepseek-v4p1-flash-1214";

const modelPrices = {
  "grok-4.7": { input: 2, cacheRead: 0.5, output: 6, unpricedCacheWrites: true },
  [fireworksFlash]: { input: 0.15, cacheRead: 0.003, output: 0.6, unpricedCacheWrites: true },
  "kimi-code/k3": { input: 3, cacheRead: 0.3, output: 15, cacheWriteFactor: 1 },
  "kimi-code/k3-256k": { input: 3, cacheRead: 0.3, output: 15, cacheWriteFactor: 1 },
  "kimi-code/k3.1-pro": { input: 2, cacheRead: 0.2, output: 10, cacheWriteFactor: 1 },
  "kimi-code/k3.1-pro-highspeed": { input: 4, cacheRead: 0.2, output: 20, cacheWriteFactor: 1 },
  "kimi-code/k3.2-flash": { input: 0.3, cacheRead: 0.006, output: 1.2, cacheWriteFactor: 1 },
  "gemini-4-carbon": { input: 4, cacheRead: 0.2, output: 20, cacheWriteFactor: 1 },
  "gemini-4-neon": { input: 3, cacheRead: 0.15, output: 15, cacheWriteFactor: 1 },
  "gemini-4-hydrogen": { input: 1.5, cacheRead: 0.075, output: 7.5, cacheWriteFactor: 1 },
  "gemini-helium": { input: 1.5, cacheRead: 0.075, output: 7.5, cacheWriteFactor: 1 },
  "gemini-3.8-flash": { input: 1.5, cacheRead: 0.15, output: 7.5, cacheWriteFactor: 1 },
  "gemini-3.6-flash": { input: 1.5, cacheRead: 0.15, output: 7.5, cacheWriteFactor: 1 },
  "gemini-3.5-flash-lite": { input: 0.3, cacheRead: 0.03, output: 2.5, cacheWriteFactor: 1 },
  "gemini-3.1-pro": {
    input: 2,
    cacheRead: 0.2,
    output: 12,
    long: { over: 200_000, input: 2, output: 1.5 },
    cacheWriteFactor: 1,
  },
  "gemini-3.1-flash-lite": {
    input: 0.25,
    cacheRead: 0.025,
    output: 1.5,
    cacheWriteFactor: 1,
  },
  "gemini-3-flash": { input: 0.5, cacheRead: 0.05, output: 3, cacheWriteFactor: 1 },
  "claude-fable-5-2": { input: 8, cacheRead: 0.2, output: 40, fast: 2 },
  "claude-mythos-5-2": { input: 8, cacheRead: 0.2, output: 40, fast: 2 },
  "claude-fable-5-1": { input: 10, cacheRead: 0.25, output: 50 },
  "claude-mythos-5-1": { input: 10, cacheRead: 0.25, output: 50 },
  "claude-fable-5": { input: 10, cacheRead: 1, output: 50 },
  "claude-mythos-5": { input: 10, cacheRead: 1, output: 50 },
  "claude-opus-5-6": { input: 4, cacheRead: 0.2, output: 20, fast: 2 },
  "claude-opus-5-5": { input: 4, cacheRead: 0.2, output: 20, fast: 2 },
  "claude-opus-5": { input: 5, cacheRead: 0.5, output: 25, fast: 2 },
  "claude-opus-4-8": { input: 5, cacheRead: 0.5, output: 25 },
  "claude-opus-4-7": { input: 5, cacheRead: 0.5, output: 25 },
  "claude-opus-4-6": { input: 5, cacheRead: 0.5, output: 25 },
  "claude-opus-4-5": { input: 5, cacheRead: 0.5, output: 25 },
  "claude-opus-4-1": { input: 15, cacheRead: 1.5, output: 75 },
  "claude-opus-4": { input: 15, cacheRead: 1.5, output: 75 },
  "claude-sonnet-5-6": { input: 2, cacheRead: 0.1, output: 10 },
  "claude-sonnet-5-5": { input: 2, cacheRead: 0.1, output: 10 },
  "claude-sonnet-5": { input: 2, cacheRead: 0.2, output: 10 },
  "claude-sonnet-4-6": { input: 3, cacheRead: 0.3, output: 15 },
  "claude-sonnet-4-5": { input: 3, cacheRead: 0.3, output: 15 },
  "claude-sonnet-4": { input: 3, cacheRead: 0.3, output: 15 },
  "claude-haiku-5-5": {
    input: 0.1,
    cacheRead: 0.01,
    output: 0.5,
    long: { over: 100_000, input: 5, output: 5 },
  },
  "claude-haiku-4-5": { input: 1, cacheRead: 0.1, output: 5 },
  "gpt-6.3-astra": { input: 8, cacheRead: 0.4, output: 40, fast: 2, long: longGpt },
  "gpt-6.2-astra": { input: 8, cacheRead: 0.4, output: 40, fast: 2, ultrafast: 3, long: longGpt },
  "gpt-6-astra": { input: 10, cacheRead: 1, output: 50, fast: 2, ultrafast: 6, long: longGpt },
  "gpt-6.2-sol": { input: 2, cacheRead: 0.1, output: 10, fast: 2, ultrafast: 3, long: longGpt },
  "gpt-6.1-sol": { input: 2, cacheRead: 0.1, output: 10, fast: 2, ultrafast: 6, long: longGpt },
  "gpt-6-sol": { input: 2, cacheRead: 0.2, output: 10, fast: 2, long: longGpt },
  "gpt-6.1-terra": { input: 1, cacheRead: 0.05, output: 5, fast: 2, long: longGpt },
  "gpt-6-luna": { input: 0.1, cacheRead: 0.01, output: 0.5, fast: 2, long: longGpt },
  "gpt-5.6": { input: 5, cacheRead: 0.5, output: 30, fast: 2, long: longGpt },
  "gpt-5.6-sol": { input: 5, cacheRead: 0.5, output: 30, fast: 2, long: longGpt },
  "gpt-5.6-terra": { input: 2, cacheRead: 0.2, output: 12, fast: 2, long: longGpt },
  "gpt-5.6-luna": { input: 0.2, cacheRead: 0.02, output: 1.2, fast: 2, long: longGpt },
  "gpt-5.5": { input: 5, cacheRead: 0.5, output: 30, fast: 2.5, long: longGpt5 },
  "gpt-5.4": { input: 2.5, cacheRead: 0.25, output: 15, fast: 2, long: longGpt5 },
  "gpt-5.4-mini": { input: 0.75, cacheRead: 0.075, output: 4.5, fast: 2 },
  "gpt-5.4-nano": { input: 0.2, cacheRead: 0.02, output: 1.25 },
  "gpt-5.3-codex": { input: 1.75, cacheRead: 0.175, output: 14, fast: 2 },
  "gpt-5.2-codex": { input: 1.75, cacheRead: 0.175, output: 14 },
  "gpt-5.2": { input: 1.75, cacheRead: 0.175, output: 14, fast: 2 },
  "gpt-5.1-codex-max": { input: 1.25, cacheRead: 0.125, output: 10 },
  "gpt-5.1-codex-mini": { input: 0.25, cacheRead: 0.025, output: 2 },
  "gpt-5.1-codex": { input: 1.25, cacheRead: 0.125, output: 10 },
  "gpt-5.1": { input: 1.25, cacheRead: 0.125, output: 10, fast: 2 },
  "gpt-5-codex": { input: 1.25, cacheRead: 0.125, output: 10 },
  "gpt-5": { input: 1.25, cacheRead: 0.125, output: 10 },
} satisfies Record<string, ModelPrice>;

const usualCacheWriteFactor = 1.25;
const hourCacheWriteFactor = 2;

export function promptStep(tokens: number) {
  return promptSteps.find((step) => tokens > step) ?? 0;
}

function ratesFor(model: string, price: ModelPrice) {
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

export const rates = Object.entries(modelPrices).flatMap(([model, price]) =>
  ratesFor(model, price),
);
