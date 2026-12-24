import { agentNames } from "#/ui/agentNames.ts";
import { AgentIcon } from "#/ui/BrandIcon.ts";

import type { Html } from "effect/ui/html";

import type { ListedSession } from "@fleetfrog/protocol/domain/history";

type Family = Pick<ListedSession, "tool" | "startedTools">;

const listed = new Intl.ListFormat(undefined, { type: "conjunction" });

export function otherProviders<M>(h: Html.H<M>, { tool, startedTools }: Family) {
  const others = startedTools.filter((started) => started !== tool);

  if (others.length === 0) {
    return false;
  }

  const names = `Also used ${listed.format(others.map((other) => agentNames[other]))}`;

  return h.span
    .key("other-providers")
    .attr("title", names)
    .class("relative z-[1] inline-flex shrink-0 items-center gap-1 align-middle leading-none")
    .children(
      h.span.class("sr-only").children(` ${names}`),
      others.map((other) => AgentIcon(h, other, "size-3.5").key(other)),
    );
}

export function providersOn<M>(
  h: Html.H<M>,
  family: Family,
  { provider = agentNames[family.tool], machine }: { provider?: string; machine: string },
) {
  const others = otherProviders(h, family);

  const place = ` on ${machine}`;

  return others === false ? [provider, place] : [provider, " ", others, place];
}
