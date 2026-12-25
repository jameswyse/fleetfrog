import { agentNames } from "#/ui/agentNames.ts";
import { AgentIcon } from "#/ui/BrandIcon.ts";

import type { View } from "effect/ui";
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

export function providerMarks<M>(
  h: Html.H<M>,
  { tool, startedTools }: Family,
  { id }: { readonly id: string },
) {
  const tools = [tool, ...startedTools.filter((started) => started !== tool)];
  const names = listed.format(tools.map((used) => agentNames[used]));

  return h.span
    .key("providers")
    .attrs({ id, title: names })
    .class("relative z-[1] flex w-7.5 shrink-0 flex-wrap items-center gap-0.5")
    .children(
      h.span.class("sr-only").children(names),
      tools.map((used) => AgentIcon(h, used, tools.length === 1 ? "size-5" : "size-3.5").key(used)),
    );
}

export function providersOn<M>(
  h: Html.H<M>,
  family: Family,
  {
    provider = agentNames[family.tool],
    machine,
  }: { provider?: string; machine: string | View.Content<M> },
): ReadonlyArray<string | View.Content<M>> {
  const others = otherProviders(h, family);

  return others === false ? [provider, " on ", machine] : [provider, " ", others, " on ", machine];
}
