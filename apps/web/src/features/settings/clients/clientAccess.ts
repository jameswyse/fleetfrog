import { Redacted } from "effect";
import { SecureRandom } from "effect/crypto";

import { mcpPath } from "@fleetfrog/protocol/dashboard/clientApi";

import { projectName } from "../../projects/projectLabels.ts";
import { action, panel, primary, row } from "./accessStyles.ts";

import type { Html } from "effect/ui/html";

import type { ClientGrant } from "@fleetfrog/protocol/dashboard/clientGrants";
import type { ProjectSnapshot } from "@fleetfrog/protocol/projects";

import type { ClientTask } from "./ClientEditor.ts";

const signedInOn = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

export function accessSummary(
  grant: Pick<ClientGrant, "projects" | "access" | "historyRead">,
  data: ProjectSnapshot | null,
) {
  const projects =
    grant.projects === "all"
      ? "All current and future projects, and everything in the Library. Includes every machine’s hostname, operating system, hardware, online status and latest reading, plus active repository keys and labels across the fleet."
      : `${new Intl.ListFormat().format(grant.projects.map((id) => projectName(data, id)))}. Includes their Library items, and the hostname, operating system, hardware, online status and latest reading of each machine they’re on.`;

  const history =
    grant.projects === "all" ? "Can read sessions and plan limits" : "Can read sessions";

  return {
    projects,
    role: grant.access === "edit" ? "Can edit projects and save to the Library" : "Read only",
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
    h.p.class("mt-1 max-w-prose text-ink-muted").children(
      "To connect an MCP client, add ",
      h.code
        .attrs({ dir: "ltr", translate: "no" })
        .class("font-mono text-xs text-ink select-all")
        .children(origin + mcpPath),
      " to it, then sign in to FleetFrog when it asks.",
    ),
    h.p
      .class("mt-2 max-w-prose text-ink-muted")
      .children(
        "For fleetfrog-cli, or a client that can’t sign in, choose Connect reader to create a token. Every agent using a client shares its access, even after you sign out or change your password.",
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
                    grant.signedIn &&
                      h.p
                        .class("text-ink-muted")
                        .children(
                          `Signed in through ${grant.signedIn.through} on ${signedInOn.format(new Date(grant.signedIn.at))}`,
                        ),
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
