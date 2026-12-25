import { agentNames } from "#/ui/agentNames.ts";

import type { HistoryTool, PromptSender } from "@fleetfrog/protocol/domain/history";

export interface SentPrompt {
  readonly fromAgent: boolean;
  readonly sender?: PromptSender;
}

export function senderName({ fromAgent, sender }: SentPrompt, ownTool: HistoryTool) {
  switch (sender?.kind) {
    case "app":
      return `From ${sender.app}`;
    case "agent":
      return `From ${sender.session === null ? `an agent in ${sender.app}` : agentNames[sender.session.tool]}`;
    case undefined:
      return fromAgent ? `From ${agentNames[ownTool]}` : "You";

    default: {
      const _exhaustive: never = sender;

      return _exhaustive;
    }
  }
}
