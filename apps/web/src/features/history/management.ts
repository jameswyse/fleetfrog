import { Redacted } from "effect";

import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { linkedFolders } from "@fleetfrog/protocol/projects";

import { projectName, visibleSpaces } from "../privateProjects/projectLabels.ts";
import { action, panel, primary, row } from "./reader.ts";
import { Message, readReceipts } from "./state.ts";

import type { Html } from "effect/ui/html";

import type { Grants, HistoryChange, HistorySources } from "@fleetfrog/protocol/dashboard/history";
import type { ProjectSnapshot } from "@fleetfrog/protocol/projects";

import type { Model } from "./state.ts";

type H = Html.H<Message>;
const propose = (change: HistoryChange) => Message.Proposed({ change: Redacted.make(change) });
type Sources = typeof HistorySources.Type;

function checkouts(data: ProjectSnapshot | null) {
  return (data?.projects ?? []).flatMap((project) =>
    project.links.flatMap((link) =>
      link.copies.map((copy) => ({ ...copy, project: project.projectId })),
    ),
  );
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

  function instructions(source: Sources[number], status: string) {
    if (!source.active) {
      return h.p.class("text-xs text-ink-muted").children(source.id);
    }

    if (!data?.projects.some((project) => project.projectId === source.project)) {
      return h.p
        .class("text-ink-muted")
        .children("Project unavailable. Refresh to check its folders before importing.");
    }

    if (shared(source.project, source.machine, source.folder)) {
      return conflict();
    }

    return h.div
      .class("space-y-1 rounded-md bg-fill p-3")
      .children(
        h.p.class("font-medium").children("Approved · ", status),
        h.p
          .class("text-ink-muted")
          .children(
            "Use a v1 agent built from the same revision as the hub. Keep the account, FLEETFROG_INSTANCE and FLEETFROG_CONFIG_DIR you used to pair this machine. Check the folder and exclusions before typing import.",
          ),
        h.code.class("block text-xs").children(`fleetfrog history preview ${source.id}`),
        h.code.class("block text-xs").children(`fleetfrog history import ${source.id}`),
      );
  }

  const available = copies.filter(
    (copy) =>
      !sources.some(
        (source) =>
          source.active &&
          source.project === copy.project &&
          source.machine === copy.machineId &&
          source.folder === copy.path,
      ),
  );

  return h.div.class("space-y-4").children(
    h.section.class(panel).children(
      h.h2.class("text-base font-semibold").children("Import sources"),
      h.p
        .class("mt-1 text-ink-muted")
        .children(
          "Approve a repository copy, then preview and confirm the import on that machine. Stop and approve it again after changing project links. Refresh to see changes from other tabs.",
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

            const status = copy ? (copy.online ? "Online" : "Offline") : "Copy unavailable";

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
                          projectName(data, source.project),
                          " · ",
                          copy?.machine ?? source.machine ?? "Removed machine",
                        ),
                      h.p.class("font-mono text-xs").children(visibleSpaces(source.folder)),
                    ),
                  source.active
                    ? h.button
                        .class(action)
                        .on("click", propose({ _tag: "Stop", source: source.id }))
                        .children("Stop imports")
                    : h.span.class("text-ink-muted").children("Stopped"),
                ),
                instructions(source, status),
              );
          }),
        ),
      data && h.h3.class("mt-4 font-medium").children("Available copies"),
      data &&
        (available.length === 0
          ? h.p
              .class("mt-2 text-ink-muted")
              .children(
                "No more copies available. Link a repository in ",
                h.a
                  .class("text-accent-text underline")
                  .attr("href", "/projects")
                  .children("Projects"),
                " and scan its machine.",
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
                      h.p.class("font-mono text-xs").children(visibleSpaces(copy.path)),
                    ),
                  shared(copy.project, copy.machineId, copy.path)
                    ? conflict()
                    : h.button
                        .class(action)
                        .on(
                          "click",
                          propose({
                            _tag: "Approve",
                            machine: MachineId.make(copy.machineId),
                            folder: copy.path,
                            project: copy.project,
                          }),
                        )
                        .children("Approve copy"),
                ),
              ),
            )),
    ),
  );
}

export function clientAccess(h: H, grants: typeof Grants.Type) {
  return h.section.class(panel).children(
    h.h2.class("text-base font-semibold").children("Client access"),
    h.p
      .class("mt-1 text-ink-muted")
      .children(
        "History access lets a Projects client search and read conversations, tool results and usage across all your projects. Clients can't manage sources, move sessions or delete them.",
      ),
    grants.length === 0
      ? h.p
          .class("mt-3")
          .children(
            "No Projects grants. Create a separate grant for each client before allowing history access.",
          )
      : h.ul.class("mt-3 divide-y divide-line").children(
          grants.map((grant) =>
            h.li
              .key(grant.id)
              .class(row + " py-3")
              .children(
                h.div.children(
                  h.p
                    .class("font-medium")
                    .children(
                      `Projects: ${grant.access} · History: ${grant.historyRead ? "read" : "off"}`,
                    ),
                  h.code.class("text-xs text-ink-muted").children(grant.id),
                ),
                h.button
                  .class(action)
                  .on(
                    "click",
                    propose({ _tag: "Permit", grant: grant.id, read: !grant.historyRead }),
                  )
                  .children(grant.historyRead ? "Remove history access" : "Allow history access"),
              ),
          ),
        ),
  );
}

export function confirmation(
  h: H,
  change: HistoryChange,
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
          `This session's token counts and later events move with it. If this source is active, new sessions still go to ${importProject ? projectName(data, importProject) : "the project you approved"}. Other sessions and access stay the same.`,
        ];
      case "Purge":
        return [
          "Delete session",
          change.session,
          "This permanently deletes this session and its usage from the hub and blocks reimport across all your sources. Local files and older backups can still contain it. Save the receipt from Sources and access outside the backup so the operator can apply the deletion before reopening a restored hub.",
        ];
      case "Permit":
        return [
          change.read ? "Allow history access" : "Remove history access",
          change.grant,
          change.read
            ? "This client will be able to read history across all your current and future projects, including prompts and tool results."
            : "This client will lose history access. Its Projects access stays the same.",
        ];
      case "Approve":
        return [
          "Approve source",
          `${projectName(data, change.project)} · ${checkouts(data).find((c) => c.machineId === change.machine)?.machine ?? change.machine} · ${change.machine} · ${visibleSpaces(change.folder)}`,
          "This lets the paired machine import matching Codex sessions, including archives, into this project. Filtering can miss secrets. You still need to preview and confirm on the machine.",
        ];
      case "Stop":
        return [
          "Stop imports",
          `${source?.machine ?? ""} · ${visibleSpaces(source?.folder ?? "")} · ${change.source}`,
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
    h.code.class("block text-xs").children(detail),
    h.p.children(warning),
    model.error &&
      h.p
        .attr("role", "alert")
        .children(
          model.error === "Unavailable"
            ? "The hub didn't confirm the change. Retrying sends the same request again."
            : model.error === "Conflict"
              ? "Project links changed. Stop the old source before approving it again."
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
  const pending = h.isRunning(readReceipts);
  const button = h.button.class(action);

  return h.section
    .class(panel + " space-y-2")
    .children(
      h.h2.class("font-semibold").children("Deletion receipts"),
      h.p.children(
        "Keep these owner and session IDs outside the backup. Merge them with any earlier records in purges.json before restoring a backup.",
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
