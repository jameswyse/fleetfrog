import { groupColors } from "@fleetfrog/protocol/dashboard/projectDirectory";

import { icon } from "./directoryIcons.ts";
import { action, input, locked, Message, Page, primary } from "./directoryModel.ts";
import { badge, iconPicker } from "./iconPicker.ts";
import { projectName } from "./projectLabels.ts";

import type { Html } from "effect/ui/html";

import type { DirectoryGroup } from "@fleetfrog/protocol/dashboard/projectDirectory";
import type { Project } from "@fleetfrog/protocol/projects";

import type { Model, Snapshot, Target } from "./directoryModel.ts";

const projectType = "application/x-fleetfrog-project";

function directoryButton(h: Html.H<Message>, target: Target, blocked: boolean) {
  const button = h.button.disabled(blocked);

  if (blocked) {
    return button;
  }

  const item =
    target.kind === "project"
      ? button
          .draggable({ [projectType]: target.id }, { effectAllowed: "move" })
          .on("dragstart", Message.Drag({ id: target.id }))
          .on("dragend", Message.EndDrag())
      : button;

  return item
    .on("contextmenu", ({ x, y }) => Message.ShowMenu({ ...target, x, y }), {
      preventDefault: true,
    })
    .on(
      "keydown",
      ({ key, shift }) =>
        key === "ContextMenu" || (key === "F10" && shift)
          ? Message.ShowMenu({ ...target, x: 0, y: 0 })
          : undefined,
      { preventDefault: true },
    );
}

function dropZone(h: Html.H<Message>, model: Model, id: string) {
  return h.div
    .key(id || "unassigned")
    .dropTarget({ accepts: [projectType], dropEffect: "move" })
    .on("dragenter", Message.DragOver({ id }))
    .on("dragleave", Message.DragOver({ id: null }))
    .on("drop", Message.Drop({ id }))
    .attr("data-drop", model.dropId === id ? "true" : undefined);
}

export function contextActions(h: Html.H<Message>, model: Model, snapshot: Snapshot) {
  const menu = model.menu;

  if (!menu) {
    return null;
  }

  const project =
    menu.kind === "project" ? snapshot.projects.find((p) => p.projectId === menu.id) : undefined;

  const group =
    menu.kind === "group" ? snapshot.directory.groups.find((g) => g.id === menu.id) : undefined;

  if (!project && !group) {
    return null;
  }

  const row = "flex min-h-9 w-full items-center gap-2 rounded-md px-2 text-left hover:bg-ink/5";

  return h.dialog
    .modal(true)
    .attr("aria-label", "Actions for " + (group?.name ?? project?.name ?? ""))
    .attr("closedby", "any")
    .class(
      "fixed inset-auto m-0 w-56 max-w-[95vw] overflow-auto overscroll-contain rounded-xl border border-line bg-surface p-1.5 text-sm text-ink shadow-xl backdrop:bg-transparent",
    )
    .style({
      left: menu.x ? "clamp(8px," + String(menu.x) + "px,100vw - 15rem)" : "calc(50vw - 7rem)",
      top: menu.y ? "clamp(8px," + String(menu.y) + "px,100dvh - 15rem)" : "25dvh",
    })
    .on("cancel", Message.HideMenu())
    .children(
      h.p
        .class("truncate px-2 py-1.5 text-xs font-medium text-ink-muted")
        .children(project?.name ?? group?.name),
      project && [
        h.button
          .class(row)
          .on("click", Message.Selected({ projectId: project.projectId }))
          .children(icon(h, "project"), "Open project"),
        h.button
          .class(row)
          .on("click", Message.EditProject({ id: project.projectId }))
          .children(icon(h, "edit"), "Edit project"),
        h.button
          .class(row + " text-danger")
          .on("click", Message.DeleteProject({ id: project.projectId }))
          .children(icon(h, "trash"), "Delete project"),
      ],
      group &&
        (model.page._tag === "Groups"
          ? [
              h.button
                .class(row)
                .on("click", Message.Opened({ page: Page.Group({ original: group }) }))
                .children(icon(h, "edit"), "Edit group"),
              h.button
                .class(row + " text-danger")
                .on(
                  "click",
                  Message.Opened({ page: Page.Group({ original: group }), confirm: true }),
                )
                .children(icon(h, "trash"), "Delete group"),
            ]
          : [
              h.button
                .class(row)
                .on("click", Message.Opened({ page: Page.Create({}), groupId: group.id }))
                .children(icon(h, "plus"), "Create project here"),
              h.a
                .class(row)
                .attr("href", "/settings/groups")
                .children(icon(h, "groups"), "Manage groups"),
            ]),
      h.button
        .class(row + " border-t border-line text-ink-muted")
        .on("click", Message.HideMenu())
        .children(icon(h, "close"), "Cancel"),
    );
}

export function groupLabel(group: DirectoryGroup) {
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

    return directoryButton(h, { kind: "project", id: projectId }, blocked)
      .key(projectId)
      .class(
        "flex w-full min-h-9 cursor-grab items-center gap-2.5 rounded-md px-2.5 py-1.5 active:cursor-grabbing text-left disabled:opacity-70 " +
          (active ? "bg-ink/10 font-semibold text-ink" : "hover:bg-ink/5"),
      )
      .attrs({ "aria-current": active ? "page" : undefined, title })
      .on("click", Message.Selected({ projectId }))
      .children(
        badge(h, byProject.get(projectId)?.icon ?? null, "project"),
        h.span.class("min-w-0 truncate").children(title),
      );
  };

  const sections = [...groups, null].map((group) => {
    const id = group?.id ?? "";
    const name = group ? groupLabel(group) : "Ungrouped";

    const members = snapshot.projects.filter(
      (p) =>
        (byProject.get(p.projectId)?.groupId ?? "") === id &&
        (!query ||
          (groups.length > 0 && name.toLowerCase().includes(query)) ||
          p.name.toLowerCase().includes(query)),
    );

    return { group, id, name, members };
  });

  const visible = sections.filter(({ members }) => members.length);
  const targets = model.dragging ? sections.filter(({ members }) => !members.length) : [];

  const section = ({ group, id, name, members }: (typeof sections)[number]) => {
    if (!groups.length) {
      return h.div.class("space-y-1 px-3").children(members.map(row));
    }

    const open = Boolean(query) || !model.collapsed.includes(id);

    return dropZone(h, model, id)
      .class("project-group px-3 py-1")
      .attr("data-color", group?.color ?? "none")
      .children(
        (group ? directoryButton(h, { kind: "group", id }, blocked) : h.button.disabled(blocked))
          .class(
            "flex min-h-9 w-full items-center gap-2 rounded-lg px-2 font-medium hover:bg-ink/5",
          )
          .attrs({
            "aria-expanded": query ? undefined : open ? "true" : "false",
            title: query ? "Groups stay open while you search" : name,
          })
          .on("click", () => (query ? undefined : Message.ToggledGroup({ id })))
          .children(
            !query && h.span.class(open ? "" : "-rotate-90").children(icon(h, "down")),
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
            .children(members.map(row)),
      );
  };

  return h.div
    .class("max-h-72 space-y-px overflow-y-auto overscroll-contain md:max-h-[calc(100dvh-11rem)]")
    .children(
      visible.map(section),
      targets.map(section),
      !visible.length && h.p.class("p-3 text-ink-muted").children("No matching projects."),
    );
}

export function groupSettings(h: Html.H<Message>, model: Model, snapshot: Snapshot) {
  const { groups, appearances } = snapshot.directory;
  const blocked = locked(model);

  return h.div.class("space-y-5").children(
    h.div.class("flex flex-wrap items-center justify-between gap-3").children(
      h.p
        .class("text-ink-muted")
        .children(
          "Choose a group when you create or edit a project, or drag a project into a group in the sidebar.",
        ),
      h.button
        .class(primary)
        .disabled(blocked)
        .on("click", Message.Opened({ page: Page.Group({ original: null }) }))
        .children(icon(h, "plus"), "Create group"),
    ),
    h.div.class("space-y-2").children(
      groups.map((group) => {
        const count = appearances.filter((item) => item.groupId === group.id).length;

        return h.div
          .key(group.id)
          .class("project-group flex items-center rounded-xl border border-line pr-1")
          .attr("data-color", group.color ?? "none")
          .children(
            directoryButton(h, { kind: "group", id: group.id }, blocked)
              .class(
                "flex min-w-0 flex-1 items-center gap-2 px-2 py-3 text-left hover:bg-ink/5 sm:gap-3 sm:px-4",
              )
              .on("click", Message.Opened({ page: Page.Group({ original: group }) }))
              .children(
                h.span.class("group-mark").children(badge(h, group.icon, "folder")),
                h.span
                  .class("min-w-0 flex-1")
                  .children(
                    h.strong.class("block font-semibold").children(group.name),
                    h.span
                      .class("text-xs text-ink-muted")
                      .children(count === 1 ? "1 project" : String(count) + " projects"),
                  ),
                icon(h, "edit"),
              ),
          );
      }),
    ),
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
                        .class("grid size-4 place-items-center rounded-full bg-surface text-ink")
                        .children(icon(h, "done")),
                  ),
              ),
          ),
        ),
      ),
      iconPicker(h, model),
      h.div.class("flex flex-wrap items-center gap-2").children(
        h.button
          .class(primary)
          .attr("type", "submit")
          .disabled(blocked)
          .children(!original ? "Create group" : "Save changes"),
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

export function groupPicker(h: Html.H<Message>, model: Model, snapshot: Snapshot) {
  const blocked = locked(model);

  return h.label.class("font-medium").children(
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
  );
}
