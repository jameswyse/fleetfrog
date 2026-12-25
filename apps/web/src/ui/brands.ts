import { Schema } from "effect";

import { HistoryTool } from "@fleetfrog/protocol/domain/history";

export type Brand =
  | "anthropic"
  | "openai"
  | "deepseek"
  | "xai"
  | "pi"
  | "opencode"
  | "kimi"
  | "google"
  | "zai";

export const agentBrands = {
  "claude-code": "anthropic",
  codex: "openai",
  deepseek: "deepseek",
  "grok-build": "xai",
  pi: "pi",
  opencode: "opencode",
  "kimi-code": "kimi",
  antigravity: "google",
  zcode: "zai",
} satisfies Record<HistoryTool, Brand>;

const isAgent = Schema.is(HistoryTool);

export function agentBrand(agent: string | null): Brand | null {
  return isAgent(agent) ? agentBrands[agent] : null;
}

const modelPrefixes: ReadonlyArray<readonly [prefix: string, brand: Brand]> = [
  ["claude", "anthropic"],
  ["gpt", "openai"],
  ["deepseek-", "deepseek"],
  ["grok-", "xai"],
  ["k3", "kimi"],
  ["kimi-", "kimi"],
  ["gemini-", "google"],
  ["glm-", "zai"],
];

export function modelBrand(model: string | null): Brand | null {
  const name = model?.split("/").at(-1) ?? "";

  return modelPrefixes.find(([prefix]) => name.startsWith(prefix))?.[1] ?? null;
}
