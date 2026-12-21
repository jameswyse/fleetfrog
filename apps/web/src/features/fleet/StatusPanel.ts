import { ArrowUpRight } from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { plural } from "#/ui/plural.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";

import { SidePanel, SideDetail } from "../settings/SettingsSection.ts";
import { ConnectionStatus, ActionsText, repositoryCount } from "./MachineStatus.ts";

import type { Html } from "effect/ui/html";

import type { Machine, Fleet } from "@fleetfrog/protocol/domain/fleet";

export function StatusPanel<M>(
  h: Html.H<M>,
  { machine, fleet }: { machine: Machine; fleet: Fleet },
) {
  const { githubCli } = machine.info;

  return SidePanel(h, {
    title: "Status",
    children: [
      SideDetail(h, { term: "Connection", children: [ConnectionStatus(h, { machine })] }),
      SideDetail(h, {
        term: "Repositories",
        children: [plural(repositoryCount(fleet, machine), "repository", "repositories")],
      }),
      SideDetail(h, {
        term: "Last scan",
        children: [
          machine.lastStatusAt === null
            ? "Not yet"
            : RelativeTime(h, { key: "status", props: { at: machine.lastStatusAt } }),
        ],
      }),
      SideDetail(h, {
        term: "Last folder search",
        children: [
          machine.lastDiscoveryAt === null
            ? "Not yet"
            : RelativeTime(h, { key: "discovery", props: { at: machine.lastDiscoveryAt } }),
        ],
      }),
      SideDetail(h, { term: "Actions", children: [ActionsText(h, { machine })] }),
      SideDetail(h, {
        term: "GitHub CLI",
        children:
          githubCli._tag === "Available"
            ? [
                "Signed in as ",
                h.a
                  .attrs({
                    href: "https://github.com/" + encodeURIComponent(githubCli.login),
                    target: "_blank",
                    rel: "noreferrer",
                  })
                  .class(
                    "inline-flex items-center gap-0.5 text-accent-text underline-offset-2 hover:underline",
                  )
                  .children(
                    h.span.attr("data-personal", "").children(githubCli.login),
                    Icon(h, ArrowUpRight, "size-3.5"),
                    h.span.class("sr-only").children(" (opens in a new tab)"),
                  ),
              ]
            : ["Not available"],
      }),
    ],
  });
}
