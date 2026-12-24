import { agentNames } from "#/ui/agentNames.ts";
import { AgentIcon } from "#/ui/BrandIcon.ts";

import type { Html } from "effect/ui/html";

import type { ListedSession } from "@fleetfrog/protocol/domain/history";

type Family = Pick<ListedSession, "tool" | "startedTools">;

const iconSlots = 3;

const listed = new Intl.ListFormat(undefined, { type: "conjunction" });

export function otherProviders<M>(h: Html.H<M>, { tool, startedTools }: Family) {
  const others = startedTools.filter((started) => started !== tool);

  if (others.length === 0) {
    return false;
  }

  const drawn = others.length > iconSlots ? others.slice(0, iconSlots - 1) : others;
  const names = `Also used ${listed.format(others.map((other) => agentNames[other]))}`;

  return h.span
    .key("other-providers")
    .attr("title", names)
    .class("relative z-[1] inline-flex shrink-0 items-center gap-1 align-middle leading-none")
    .children(
      h.span.class("sr-only").children(` ${names}`),
      drawn.map((other) => AgentIcon(h, other, "size-3.5").key(other)),
      drawn.length < others.length &&
        h.span
          .key("more")
          .attr("aria-hidden", "true")
          .class("text-xs tabular-nums")
          .children(`+${others.length - drawn.length}`),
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
