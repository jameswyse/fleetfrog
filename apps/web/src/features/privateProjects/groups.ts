import { groupColors } from "@fleetfrog/protocol/dashboard/projectDirectory";

import { icon } from "./directoryIcons.ts";
import { action, input, locked, Message, Page, primary } from "./directoryModel.ts";
import { badge, iconPicker } from "./iconPicker.ts";
import { projectName } from "./projectLabels.ts";

import type { Html } from "effect/ui/html";

import type { DirectoryGroup } from "@fleetfrog/protocol/dashboard/projectDirectory";
import type { Project } from "@fleetfrog/protocol/projects";

import type { Model, Snapshot } from "./directoryModel.ts";

function groupLabel(group: DirectoryGroup) {
  return group.name === "Ungrouped" ? "Ungrouped · group" : group.name;
}

export function groupedProjects(
  h: Html.H<Message>,
  model: Model,
  snapshot: Snapshot,
  { blocked }: { blocked: boolean },
) {
  const { groups, appearances } = snapshot.directory;
  const byProject = new Map(appearances.map((a) => [a.projectId, a]));
  const query = model.filter.trim().toLowerCase();

  const row = (project: Project) => {
    const { projectId, name } = project;
    const duplicate = snapshot.projects.some((p) => p.name === name && p.projectId !== projectId);
    const title = duplicate ? projectName(snapshot, projectId) : name;

    const active =
      projectId === model.projectId && model.page._tag !== "Groups" && model.page._tag !== "Group";

    return h.button
      .key(projectId)
      .class(
        "flex w-full min-h-10 items-center gap-2.5 rounded-lg px-2.5 py-2 text-left disabled:opacity-70 " +
          (active ? "bg-ink/10 font-semibold text-ink" : "hover:bg-ink/5"),
      )
      .attrs({ "aria-current": active ? "page" : undefined, title })
      .disabled(blocked)
      .on("click", Message.Selected({ projectId }))
      .children(
        badge(h, byProject.get(projectId)?.icon ?? null, "project"),
        h.span.class("min-w-0 truncate").children(title),
      );
  };

  const section = (group: DirectoryGroup | null) => {
    const id = group?.id ?? "";
    const name = group ? groupLabel(group) : "Ungrouped";

    const members = snapshot.projects.filter(
      (p) =>
        (byProject.get(p.projectId)?.groupId ?? "") === id &&
        (!query ||
          (groups.length > 0 && name.toLowerCase().includes(query)) ||
          p.name.toLowerCase().includes(query)),
    );

    if (!members.length && (!group || query)) {
      return null;
    }

    if (!groups.length) {
      return h.div.class("space-y-1").children(members.map(row));
    }

    const open = Boolean(query) || !model.collapsed.includes(id);

    return h.div
      .key(id || "unassigned")
      .class("project-group rounded-xl p-1")
      .attr("data-color", group?.color ?? "none")
      .children(
        h.button
          .class(
            "flex min-h-10 w-full items-center gap-2 rounded-lg px-2 font-medium hover:bg-ink/5",
          )
          .attrs({ "aria-expanded": open ? "true" : "false", title: name })
          .disabled(Boolean(query))
          .on("click", Message.ToggledGroup({ id }))
          .children(
            h.span.class(open ? "" : "-rotate-90").children(icon(h, "down")),
            h.span.class("group-mark").children(badge(h, group?.icon ?? null, "folder")),
            h.span.class("truncate").children(name),
            h.span
              .class("ml-auto text-xs font-normal text-ink-muted tabular-nums")
              .attr("aria-hidden", "true")
              .children(String(members.length)),
          ),
        open &&
          h.div
            .class(
              "relative ml-4 space-y-0.5 pl-2 before:absolute before:inset-y-1 before:left-0 before:border-l before:border-ink-muted/35",
            )
            .children(
              members.length
                ? members.map(row)
                : h.p.class("py-2 pl-2.5 text-xs text-ink-muted").children("No projects"),
            ),
      );
  };

  const sections = [...groups, null].map(section);

  return h.div
    .class(
      "max-h-72 space-y-1.5 overflow-y-auto overscroll-contain p-1 md:max-h-[calc(100dvh-14rem)]",
    )
    .children(
      sections,
      !sections.some(Boolean) && h.p.class("p-3 text-ink-muted").children("No matching projects."),
    );
}

export function groupSettings(h: Html.H<Message>, model: Model, snapshot: Snapshot) {
  const { groups, appearances } = snapshot.directory;
  const blocked = locked(model);

  const back = h.button
    .class(action)
    .attr("type", "button")
    .disabled(blocked)
    .on("click", Message.Cancel())
    .children("Back to projects");

  return h.div.class("space-y-4").children(
    h.p
      .class("text-ink-muted")
      .children(
        "Select a project's icon to choose its group. Each project can belong to one group.",
      ),
    h.div.class("flex flex-wrap gap-2").children(
      h.button
        .class(primary)
        .disabled(blocked)
        .on("click", Message.Opened({ page: Page.Group({ original: null }) }))
        .children(icon(h, "plus"), "Create group"),
      back,
    ),
    groups.map((group) => {
      const count = appearances.filter((item) => item.groupId === group.id).length;

      return h.button
        .key(group.id)
        .class(
          "project-group flex w-full items-center gap-3 rounded-xl border border-line p-4 text-left hover:border-ink-muted",
        )
        .attr("data-color", group.color ?? "none")
        .disabled(blocked)
        .on("click", Message.Opened({ page: Page.Group({ original: group }) }))
        .children(
          h.span.class("group-mark").children(badge(h, group.icon, "folder")),
          h.span.class("min-w-0 flex-1 font-semibold").children(group.name),
          h.span
            .class("text-ink-muted")
            .children(count === 1 ? "1 project" : String(count) + " projects"),
          icon(h, "edit"),
        );
    }),
  );
}

export function directoryForm(h: Html.H<Message>, model: Model, snapshot: Snapshot) {
  const blocked = locked(model);
  const { page } = model;
  const original = page._tag === "Group" ? page.original : null;

  if (model.confirm && original) {
    const count = snapshot.directory.appearances.filter(
      (item) => item.groupId === original.id,
    ).length;

    return h.div.class("space-y-4").children(
      h.p.children(`Delete “${original.name}”?`),
      h.p.children(
        count === 1
          ? "The project will move to Ungrouped."
          : count
            ? `All ${count} projects will move to Ungrouped.`
            : "This group is empty.",
      ),
      h.button
        .class(action)
        .disabled(blocked)
        .on("click", Message.Confirm({ confirm: false }))
        .children("Cancel"),
      h.button
        .class("min-h-10 rounded-md bg-danger px-3 font-medium text-surface")
        .disabled(blocked)
        .on("click", Message.RemoveGroup({ directoryRevision: snapshot.directory.revision }))
        .children("Delete group"),
    );
  }

  return h.form
    .class("grid min-w-0 gap-5")
    .on("submit", Message.SaveDirectory())
    .children(
      page._tag === "Group"
        ? [
            h.label.class("font-medium").children(
              "Group name",
              h.input
                .class(input)
                .attrs({ required: "", maxlength: "60", pattern: ".*\\S.*", placeholder: "Work" })
                .disabled(blocked)
                .value(model.name)
                .on("input", ({ value }) => Message.Named({ name: value })),
            ),
            h.fieldset.children(
              h.legend.class("mb-2 font-medium").children("Background colour"),
              h.div.class("flex flex-wrap gap-1").children(
                [null, ...groupColors].map((color) =>
                  h.label
                    .class(
                      "group-mark grid size-10 cursor-pointer place-items-center rounded-lg has-checked:bg-ink/10 focus-within:outline-2",
                    )
                    .attr("title", color ?? "No colour")
                    .attr("data-color", color ?? "none")
                    .children(
                      h.input
                        .class("sr-only")
                        .attrs({ type: "radio", name: "color", "aria-label": color ?? "No colour" })
                        .disabled(blocked)
                        .checked(model.color === color)
                        .on("change", () => Message.Tinted({ color })),
                      h.span
                        .class(
                          "grid size-6 place-items-center rounded-full border border-ink-muted/60 " +
                            (color ? "bg-current" : "bg-canvas"),
                        )
                        .children(
                          model.color === color &&
                            h.span
                              .class(
                                "grid size-4 place-items-center rounded-full bg-surface text-ink",
                              )
                              .children(icon(h, "done")),
                        ),
                    ),
                ),
              ),
            ),
          ]
        : h.label.class("font-medium").children(
            "Group",
            h.select
              .class(input)
              .disabled(blocked)
              .value(model.groupId ?? "")
              .on("change", ({ value }) => Message.ChoseGroup({ id: value || null }))
              .children(
                h.option.attr("value", "").children("Ungrouped"),
                snapshot.directory.groups.map((group) =>
                  h.option.attr("value", group.id).children(groupLabel(group)),
                ),
              ),
          ),
      iconPicker(h, model),
      h.div.class("flex flex-wrap items-center gap-2").children(
        h.button
          .class(primary)
          .attr("type", "submit")
          .disabled(blocked)
          .children(page._tag === "Group" && !original ? "Create group" : "Save changes"),
        h.button
          .class(action)
          .attr("type", "button")
          .disabled(blocked)
          .on("click", Message.Cancel())
          .children("Cancel"),
        original &&
          h.button
            .class("ml-auto min-h-10 px-2 font-medium text-danger")
            .attr("type", "button")
            .disabled(blocked)
            .on("click", Message.Confirm({ confirm: true }))
            .children("Delete group"),
      ),
    );
}
