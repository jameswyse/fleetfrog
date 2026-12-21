import { Redacted } from "effect";
import { SecureRandom } from "effect/crypto";

import { HistoryTool } from "@fleetfrog/protocol/domain/history";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { linkedFolders } from "@fleetfrog/protocol/projects";

import { projectName, visibleSpaces } from "../projects/projectLabels.ts";
import { Message, ReadReceipts } from "./historyModel.ts";
import { action, panel, primary, row, toolName } from "./reader.ts";

import type { Html } from "effect/ui/html";

import type { ClientGrant } from "@fleetfrog/protocol/dashboard/clientGrants";
import type { SessionOrSourceChange, HistorySources } from "@fleetfrog/protocol/dashboard/history";
import type { ProjectSnapshot } from "@fleetfrog/protocol/projects";

import type { ClientTask, Model } from "./historyModel.ts";

type H = Html.H<Message>;

const propose = (change: SessionOrSourceChange) =>
  Message.Proposed({ change: Redacted.make(change) });
type Sources = typeof HistorySources.Type;

function checkouts(data: ProjectSnapshot | null) {
  return (data?.projects ?? []).flatMap((project) =>
    project.links.flatMap((link) =>
      link.copies.map((copy) => ({ ...copy, project: project.projectId, repository: link.key })),
    ),
  );
}

function checkoutLabel(folder: string, repository: string | null) {
  return repository
    ? `${visibleSpaces(repository)} · ${visibleSpaces(folder)}`
    : visibleSpaces(folder);
}

export function management(h: H, data: ProjectSnapshot | null, sources: Sources) {
  const copies = checkouts(data);
  const folders = [...copies, ...(data?.projects.flatMap(linkedFolders) ?? [])];

  const shared = (project: string, machine: string | null, path: string) =>
    folders.some(
      (other) => other.project !== project && other.machineId === machine && other.path === path,
    );

  const conflict = () =>
    h.p
      .class("text-changes")
      .children("Resolve the shared folder in Projects before importing history.");

  function instructions(source: Sources[number], copy: (typeof copies)[number] | undefined) {
    if (!source.active) {
      return h.p.class("text-xs text-ink-muted").children(source.id);
    }

    if (!copy) {
      return h.p
        .class("text-ink-muted")
        .children("Copy unavailable. Check the repository link in Projects, then refresh.");
    }

    if (copy.repository !== source.repository) {
      return h.p
        .class("text-ink-muted")
        .children(
          "Imports paused. The last scan found a different repository here. Stop this source to approve the new one.",
        );
    }

    if (shared(source.project, source.machine, source.folder)) {
      return conflict();
    }

    return h.div
      .class("space-y-1 rounded-md bg-fill p-3")
      .children(
        h.p.class("font-medium").children("Approved · ", copy.online ? "Online" : "Offline"),
        h.code
          .attr("dir", "ltr")
          .class("block text-xs")
          .children(`fleetfrog history preview ${source.id}`),
        h.code
          .attr("dir", "ltr")
          .class("block text-xs")
          .children(`fleetfrog history import ${source.id}`),
      );
  }

  const available = copies
    .map((copy) => ({
      ...copy,
      tools: HistoryTool.literals.filter(
        (tool) =>
          !sources.some(
            (source) =>
              source.active &&
              source.tool === tool &&
              source.project === copy.project &&
              source.machine === copy.machineId &&
              source.folder === copy.path,
          ),
      ),
    }))
    .filter((copy) => copy.tools.length > 0);

  return h.div.class("space-y-4").children(
    h.section.class(panel).children(
      h.h2.class("text-base font-semibold").children("Import sources"),
      h.p
        .class("mt-1 text-ink-muted")
        .children(
          "Approve each tool separately. Check the machine's latest scan first. Sessions match by folder and can include work from an earlier repository at the same path. Refresh after changing project links.",
        ),
      sources.some((source) => source.active) &&
        h.p
          .class("mt-2 text-ink-muted")
          .children(
            "Use a v1 agent built from the same revision as the hub. On the paired machine, keep the account, FLEETFROG_INSTANCE and FLEETFROG_CONFIG_DIR you used for pairing. Check the tool, folder and exclusions in the preview before typing import.",
          ),
      sources.length > 0 &&
        h.ul.class("mt-3 divide-y divide-line").children(
          sources.map((source) => {
            const copy = copies.find(
              (c) =>
                c.machineId === source.machine &&
                c.path === source.folder &&
                c.project === source.project,
            );

            return h.li
              .key(source.id)
              .class("space-y-2 py-3")
              .children(
                h.div.class(row).children(
                  h.div
                    .class("min-w-0")
                    .children(
                      h.h3
                        .class("font-semibold")
                        .children(
                          toolName(source.tool),
                          " · ",
                          projectName(data, source.project),
                          " · ",
                          copy?.machine ?? source.machine ?? "Removed machine",
                        ),
                      h.p
                        .attr("dir", "ltr")
                        .class("font-mono text-xs")
                        .children(checkoutLabel(source.folder, source.repository)),
                    ),
                  source.active
                    ? h.button
                        .class(action)
                        .on("click", propose({ _tag: "Stop", source: source.id }))
                        .children(
                          `Stop ${toolName(source.tool)} imports`,
                          h.span
                            .class("sr-only")
                            .children(
                              ` for ${copy?.machine ?? source.machine ?? "removed machine"} · ${visibleSpaces(source.folder)}`,
                            ),
                        )
                    : h.span.class("text-ink-muted").children("Stopped"),
                ),
                instructions(source, copy),
              );
          }),
        ),
      data && h.h3.class("mt-4 font-medium").children("Available copies"),
      data &&
        (copies.length === 0
          ? h.p
              .class("mt-2 text-ink-muted")
              .children(
                "No copies available. Link a repository in ",
                h.a
                  .class("text-accent-text underline")
                  .attr("href", "/projects")
                  .children("Projects"),
                " and scan its machine.",
              )
          : available.length === 0
            ? h.p
                .class("mt-2 text-ink-muted")
                .children(
                  "Each folder already has a source for both tools. Stop a source to change its approval.",
                )
            : h.ul.class("divide-y divide-line").children(
                available.map((copy) =>
                  h.li.class(row + " py-3").children(
                    h.div
                      .class("min-w-0")
                      .children(
                        h.p
                          .class("font-medium")
                          .children(
                            projectName(data, copy.project),
                            " · ",
                            copy.machine,
                            " · ",
                            copy.online ? "Online" : "Offline",
                            copy.archived ? " · Archived" : "",
                          ),
                        h.p
                          .attr("dir", "ltr")
                          .class("font-mono text-xs")
                          .children(checkoutLabel(copy.path, copy.repository)),
                      ),
                    shared(copy.project, copy.machineId, copy.path)
                      ? conflict()
                      : h.div.class("flex flex-wrap gap-2").children(
                          copy.tools.map((tool) =>
                            h.button
                              .key(tool)
                              .class(action)
                              .on(
                                "click",
                                propose({
                                  _tag: "Approve",
                                  tool,
                                  machine: MachineId.make(copy.machineId),
                                  folder: copy.path,
                                  repository: copy.repository,
                                  project: copy.project,
                                }),
                              )
                              .children(
                                `Approve ${toolName(tool)}`,
                                h.span
                                  .class("sr-only")
                                  .children(` for ${copy.machine} · ${visibleSpaces(copy.path)}`),
                              ),
                          ),
                        ),
                  ),
                ),
              )),
    ),
  );
}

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
  change: SessionOrSourceChange,
  data: ProjectSnapshot | null,
  sources: Sources,
  model: Model,
  importProject: string | undefined,
) {
  const source = change._tag === "Stop" ? sources.find((s) => s.id === change.source) : null;

  function describe(): [string, string, string] {
    switch (change._tag) {
      case "Move":
        return [
          "Move session",
          change.session,
          `This session's token counts and later events move with it. If this source is active, new sessions still go to ${importProject ? projectName(data, importProject) : "the project you approved"}. Readers need access to every project the hub has recorded for this session. Moving it back won't restore access on its own.`,
        ];
      case "Purge":
        return [
          "Delete session",
          change.session,
          "This permanently deletes this session and its usage from the hub and blocks reimport across all your sources. Local files and older backups can still contain it. Save the receipt from Sources and access outside the backup so the operator can apply the deletion before reopening a restored hub.",
        ];
      case "Approve":
        return [
          `Approve ${toolName(change.tool)}`,
          `${projectName(data, change.project)} · ${checkouts(data).find((c) => c.machineId === change.machine)?.machine ?? change.machine} · ${change.machine} · ${checkoutLabel(change.folder, change.repository)}`,
          change.tool === "claude-code"
            ? "Preview and confirm matching Claude Code sessions on the paired machine. Sessions with subagents stay local at import. If a subagent starts later, earlier imports remain on the hub. Filtering can miss secrets. Clients with history access can read imported prompts and tool results."
            : "Preview and confirm matching Codex sessions on the paired machine, including archives. Filtering can miss secrets. Clients with history access can read imported prompts and tool results.",
        ];
      case "Stop":
        return [
          source ? `Stop ${toolName(source.tool)} imports` : "Stop imports",
          `${source?.machine ?? ""} · ${source ? checkoutLabel(source.folder, source.repository) : ""} · ${change.source}`,
          "The hub will refuse further imports from this source. Existing history stays searchable.",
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
              ? "The repository or project links changed. Stop the old source before approving it again."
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
