import { Redacted } from "effect";
import { SecureRandom } from "effect/crypto";

import { mcpPath } from "@fleetfrog/protocol/dashboard/clientApi";

import { projectName } from "../../projects/projectLabels.ts";
import { action, panel, primary, row } from "./accessStyles.ts";

import type { Html } from "effect/ui/html";

import type { ClientGrant } from "@fleetfrog/protocol/dashboard/clientGrants";
import type { ProjectSnapshot } from "@fleetfrog/protocol/projects";

import type { ClientTask } from "./ClientEditor.ts";

export function accessSummary(
  grant: Pick<ClientGrant, "projects" | "access" | "historyRead">,
  data: ProjectSnapshot | null,
) {
  const projects =
    grant.projects === "all"
      ? "All current and future projects. Includes every machine’s hostname, operating system, hardware, online status and latest reading, plus active repository keys and labels across the fleet."
      : `${new Intl.ListFormat().format(grant.projects.map((id) => projectName(data, id)))}. Includes the hostname, operating system, hardware, online status and latest reading of each machine they’re on.`;

  const history =
    grant.projects === "all" ? "Can read sessions and plan limits" : "Can read sessions";

  return {
    projects,
    role: grant.access === "edit" ? "Can edit projects" : "Read only",
    history: grant.historyRead ? history : "Can’t read sessions",
  };
}

export function clientAccess<M>(
  h: Html.H<M>,
  grants: readonly ClientGrant[],
  data: ProjectSnapshot | null,
  origin: string,
  onOpen: (task: Redacted.Redacted<ClientTask>) => M,
) {
  const open = (task: ClientTask) => onOpen(Redacted.make(task));

  return h.section.class(panel).children(
    h.div.class(row).children(
      h.h2.class("text-base font-semibold").children("Client access"),
      h.button
        .class(primary)
        .on("click", () => open({ _tag: "Connect", id: SecureRandom.uuidV4Unsafe() }))
        .children("Connect reader"),
    ),
    h.p
      .class("mt-1 max-w-prose text-ink-muted")
      .children(
        "Use a separate token for each CLI or MCP client. Every agent using that token shares the same access, even after you sign out or change your password.",
      ),
    h.p.class("mt-2 max-w-prose text-ink-muted").children(
      "MCP clients connect to ",
      h.code
        .attrs({ dir: "ltr", translate: "no" })
        .class("font-mono text-xs text-ink select-all")
        .children(origin + mcpPath),
      " with a bearer token.",
    ),
    grants.length === 0
      ? h.p
          .class("mt-4")
          .children(
            "No clients connected. Connect a reader to share projects. Session access is off by default.",
          )
      : h.ul.class("mt-3 divide-y divide-line").children(
          grants.map((grant) => {
            const summary = accessSummary(grant, data);
            const label = grant.label ?? "Unnamed client";
            const suffix = ` for ${label} · ${grant.id}`;

            return h.li
              .key(grant.id)
              .class(row + " py-4")
              .children(
                h.div
                  .class("min-w-0 flex-1 basis-64 space-y-1")
                  .children(
                    h.h3.class("font-semibold").children(label),
                    h.p.children(summary.role, " · ", summary.history),
                    h.p.class("text-ink-muted").children(summary.projects),
                    h.code
                      .attr("dir", "ltr")
                      .class("block text-xs text-ink-muted")
                      .children(grant.id),
                  ),
                h.div.class("flex flex-wrap gap-1").children(
                  h.button
                    .class(action)
                    .on("click", open({ _tag: "Edit", grant }))
                    .children("Edit access", h.span.class("sr-only").children(suffix)),
                  h.button
                    .class("min-h-10 rounded-md px-3 font-medium text-danger hover:bg-danger-soft")
                    .on("click", open({ _tag: "Revoke", grant }))
                    .children("Revoke access", h.span.class("sr-only").children(suffix)),
                ),
              );
          }),
        ),
  );
}
