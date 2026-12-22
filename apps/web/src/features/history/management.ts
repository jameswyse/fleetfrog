import { Redacted } from "effect";
import { SecureRandom } from "effect/crypto";

import { projectName } from "../projects/projectLabels.ts";
import { Message, ReadReceipts } from "./historyModel.ts";
import { action, panel, primary, row } from "./reader.ts";

import type { Html } from "effect/ui/html";

import type { ClientGrant } from "@fleetfrog/protocol/dashboard/clientGrants";
import type { SessionChange } from "@fleetfrog/protocol/dashboard/history";
import type { ProjectSnapshot } from "@fleetfrog/protocol/projects";

import type { ClientTask, Model } from "./historyModel.ts";

type H = Html.H<Message>;

export function accessSummary(
  grant: Pick<ClientGrant, "projects" | "access" | "historyRead">,
  data: ProjectSnapshot | null,
) {
  const projects =
    grant.projects === "all"
      ? "All current and future projects. Includes machine IDs and labels, plus active repository keys and labels across the fleet."
      : new Intl.ListFormat().format(grant.projects.map((id) => projectName(data, id)));

  return {
    projects,
    role: grant.access === "edit" ? "Can edit projects" : "Read only",
    history: grant.historyRead ? "History on" : "History off",
  };
}

export function clientAccess(h: H, grants: readonly ClientGrant[], data: ProjectSnapshot | null) {
  const open = (task: ClientTask) => Message.OpenedClient({ task: Redacted.make(task) });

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
    grants.length === 0
      ? h.p
          .class("mt-4")
          .children("No clients connected. Connect a reader to share projects. History starts off.")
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

export function confirmation(
  h: H,
  change: SessionChange,
  data: ProjectSnapshot | null,
  model: Model,
  matchedProject: string | null | undefined,
) {
  function describe(): [string, string, string] {
    switch (change._tag) {
      case "Move":
        return [
          "Move session",
          change.session,
          `This session's token counts and later events move with it. ${matchedProject ? `New sessions from the same folder still go to ${projectName(data, matchedProject)}.` : "New sessions from the same folder stay where they are."} Readers need access to every project the hub has recorded for this session. Moving it back won't restore access on its own.`,
        ];
      case "Purge":
        return [
          "Delete session",
          change.session,
          "This permanently deletes this session, its subagents and their usage from the hub, and stops them being collected again. Local files and older backups can still contain them. Save the receipt from Access and deletions outside the backup so the operator can apply the deletion before reopening a restored hub.",
        ];

      default: {
        const _exhaustive: never = change;

        return _exhaustive;
      }
    }
  }

  const [label, detail, warning] = describe();

  return h.section.class(panel + " max-w-2xl space-y-4").children(
    h.h2.class("text-base font-semibold").children(label, "?"),
    change._tag === "Move" &&
      h.div
        .class("space-y-1")
        .children(
          h.p.children("From ", h.strong.children(projectName(data, change.from))),
          h.p.children("To ", h.strong.children(projectName(data, change.project))),
        ),
    h.code.attr("dir", "ltr").class("block text-xs").children(detail),
    h.p.children(warning),
    model.error &&
      h.p
        .attr("role", "alert")
        .children(
          model.error === "Unavailable"
            ? "The hub didn't confirm the change. Retrying sends the same request again."
            : model.error === "Conflict"
              ? "The session changed elsewhere. Cancel and refresh the list."
              : "The hub refused this change. Cancel and refresh the list.",
        ),
    h.div.class("flex flex-wrap gap-2").children(
      h.button
        .class(action)
        .disabled(model.saving)
        .on("click", Message.Cancelled())
        .children("Cancel"),
      h.button
        .class(
          change._tag === "Purge"
            ? "min-h-10 rounded-md bg-danger-soft px-4 font-semibold text-danger"
            : primary,
        )
        .attr("aria-disabled", model.saving ? "true" : "false")
        .on("click", Message.Confirmed())
        .children(model.saving ? "Saving…" : model.error === "Unavailable" ? "Retry" : label),
    ),
  );
}

export function deletionReceipts(h: H, model: Model) {
  const pending = h.isRunning(ReadReceipts);
  const button = h.button.class(action);

  return h.section
    .class(panel + " space-y-2")
    .children(
      h.h2.class("font-semibold").children("Deletion receipts"),
      h.p.children(
        "Keep the owner and FleetFrog session IDs outside the backup. Merge the receipts with earlier entries in purges.json before restoring a backup.",
      ),
      model.error &&
        h.p
          .attr("role", "alert")
          .children("Couldn't download deletion receipts. Check your connection and try again."),
      (pending
        ? button.attr("aria-disabled", "true")
        : button.on("click", Message.RequestedDownload())
      ).children("Download purges.json", pending && "…"),
    );
}
