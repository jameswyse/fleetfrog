import { Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { FolderCog, FolderPlus } from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { PickedIcon } from "#/ui/PickedIcon.ts";
import { sidebarList } from "#/ui/sidebarList.ts";

import { Group } from "../groups/groupCommands.ts";
import { GroupEditor } from "../groups/GroupEditor.ts";
import { groupIcon } from "../groups/groupIcon.ts";
import { ManageGroups } from "../groups/ManageGroups.ts";
import { icon } from "./directoryIcons.ts";
import { Page, Snapshot, Submission, Model as PageModel, subtle } from "./directoryModel.ts";
import { groupedProjects } from "./projectGroupCommands.ts";
import { groupLabel, projectTitle } from "./projectLabels.ts";
import { Menu, menuButton, projectMenu, type Target } from "./projectMenu.ts";

import type { Project } from "@fleetfrog/protocol/projects";

const GroupDialog = Schema.TaggedUnion({
  Manage: {},
  Edit: { group: Schema.NullOr(Group) },
});

const State = Schema.Struct({
  filter: Schema.String,
  sidebar: Schema.Boolean,
  collapsed: Schema.Array(Schema.String),
  menu: Schema.NullOr(Menu),
  dragging: Schema.NullOr(Schema.String),
  dropId: Schema.NullOr(Schema.String),
  dialog: Schema.NullOr(GroupDialog),
});

const Props = Schema.Struct({
  snapshot: Schema.NullOr(Snapshot),
  blocked: Schema.Boolean,

  panel: Schema.Literals(["Editor", "Manage", "Browse"]),
  projectId: Schema.NullOr(Schema.String),
  reveal: PageModel.fields.reveal,
});
type Model = typeof State.Type & typeof Props.Type;
const opened = { page: Page, projectId: Schema.optionalKey(Schema.String) };
const Events = UiSchema.TaggedEnum({ Opened: opened, Submitted: { submission: Submission } });

export const ListMessage = UiSchema.TaggedEnum({
  Opened: opened,
  OpenedMenu: Menu.fields,
  ClosedMenu: {},
  StartedDrag: { id: Schema.String },
  EndedDrag: {},
  DraggedOver: { id: Schema.NullOr(Schema.String) },
  Dropped: { id: Schema.String },
  ToggledSidebar: {},
  ToggledGroup: { id: Schema.String },
  Filtered: { filter: Schema.String },
  OpenedDialog: { dialog: GroupDialog },
  ClosedDialog: {},
  Revealed: {},
  ChangedPanel: {},
});

const Message = ListMessage;
type Message = typeof Message.Type;
const stop = { dragging: null, dropId: null };

const projectType = "application/x-fleetfrog-project";

function directoryButton(h: Html.H<Message>, target: Target, blocked: boolean) {
  const button = menuButton(h, target, { blocked, opened: Message.OpenedMenu });

  return !blocked && target.kind === "project"
    ? button
        .draggable({ [projectType]: target.id }, { effectAllowed: "move" })
        .on("dragstart", Message.StartedDrag({ id: target.id }))
        .on("dragend", Message.EndedDrag())
    : button;
}

function dropZone(h: Html.H<Message>, model: Model, id: string) {
  return h.div
    .key(id || "unassigned")
    .dropTarget({ accepts: [projectType], dropEffect: "move" })
    .on("dragenter", Message.DraggedOver({ id }))
    .on("dragleave", Message.DraggedOver({ id: null }))
    .on("drop", Message.Dropped({ id }))
    .attr("data-drop", model.dropId === id ? "true" : undefined);
}

function projectSections(
  h: Html.H<Message>,
  model: Model,
  snapshot: Snapshot,
  { blocked }: { blocked: boolean },
) {
  const { groups, appearances } = snapshot.directory;
  const byProject = new Map(appearances.map((a) => [a.projectId, a]));
  const query = model.filter.trim().toLowerCase();

  const row = (project: Project) => {
    const { projectId } = project;
    const title = projectTitle(snapshot, project);
    const active = projectId === model.projectId;

    return directoryButton(h, { kind: "project", id: projectId }, blocked)
      .key(projectId)
      .class(
        "flex min-h-9 cursor-grab items-center gap-2.5 active:cursor-grabbing disabled:opacity-70 " +
          (active ? "font-semibold " : "") +
          sidebarList.row(active),
      )
      .attrs({ "aria-current": active ? "page" : undefined, title })
      .on("click", Message.Opened({ page: Page.Browse(), projectId }))
      .children(
        PickedIcon(h, {
          icon: byProject.get(projectId)?.icon ?? null,
          fallback: "project",
          className: "size-5",
        }),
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
      return h.div.class(sidebarList.rows).children(members.map(row));
    }

    const open = Boolean(query) || !model.collapsed.includes(id);

    return dropZone(h, model, id)
      .class("project-group " + sidebarList.group)
      .attr("data-color", group?.color ?? "none")
      .children(
        (group ? directoryButton(h, { kind: "group", id }, blocked) : h.button.disabled(blocked))
          .class(sidebarList.heading)
          .attrs({
            "aria-expanded": query ? undefined : open ? "true" : "false",
            title: query ? "Groups stay open while you search" : name,
          })
          .on("click", () => (query ? undefined : Message.ToggledGroup({ id })))
          .children(
            groupIcon(h, group ?? { icon: null }, "size-5"),
            h.span.class("truncate").children(name),
            h.span
              .class(sidebarList.headingCount)
              .attr("aria-hidden", "true")
              .children(String(members.length)),
            !query && h.span.class(open ? "" : "-rotate-90").children(icon(h, "down")),
          ),
        open && h.div.class(sidebarList.rows).children(members.map(row)),
      );
  };

  return h.div
    .class("max-h-72 md:max-h-[calc(100dvh-10.5rem)] " + sidebarList.scroller)
    .children(
      visible.map(section),
      targets.map(section),
      !visible.length &&
        h.p
          .class("p-3 text-ink-muted")
          .children(query ? "No matching projects." : "No projects yet."),
    );
}

function sidebar(h: Html.H<Message>, model: Model, snapshot: Snapshot) {
  const blocked = model.blocked;
  const hasGroups = snapshot.directory.groups.length > 0;
  const manageLabel = hasGroups ? "Manage groups" : "New group";

  return h.nav.attr("aria-label", "Project directory").children(
    h.div.class(sidebarList.toolbar).children(
      h.button
        .class(subtle + " md:hidden")
        .attrs({
          "aria-expanded": model.sidebar ? "true" : "false",
          "aria-label": "Project list",
        })
        .on("click", Message.ToggledSidebar())
        .children(icon(h, model.sidebar ? "up" : "down")),
      h.label
        .class(
          "flex min-w-0 flex-1 min-h-9 items-center gap-2 rounded-md border border-line bg-canvas px-2.5 text-ink-muted focus-within:ring-2 focus-within:ring-accent",
        )
        .children(
          icon(h, "search"),
          h.input
            .class("w-full min-w-0 bg-transparent text-base text-ink outline-none sm:text-sm")
            .attrs({
              type: "search",
              "aria-label": "Search projects",
              placeholder: "Search projects",
            })
            .value(model.filter)
            .on("input", ({ value }) => Message.Filtered({ filter: value })),
        ),
      h.button
        .class(subtle)
        .attrs({ "aria-label": manageLabel, title: manageLabel })
        .disabled(blocked)
        .on(
          "click",
          Message.OpenedDialog({
            dialog: hasGroups ? { _tag: "Manage" } : { _tag: "Edit", group: null },
          }),
        )
        .children(Icon(h, hasGroups ? FolderCog : FolderPlus)),
      h.button
        .class(subtle)
        .attrs({ "aria-label": "Create project", title: "Create project" })
        .disabled(blocked)
        .on("click", Message.Opened({ page: Page.Create({ groupId: null }) }))
        .children(icon(h, "plus")),
    ),
    h.div
      .class((model.sidebar ? "" : "hidden ") + "md:block")
      .children(projectSections(h, model, snapshot, { blocked })),
  );
}

export const ProjectList = Html.component({
  name: "ProjectList",
  props: Props,
  model: State,
  message: Message,
  events: Events,
  restore: false,
  children: ({ model: { dialog }, props: { snapshot } }) => {
    const groups = snapshot?.directory.groups ?? [];
    const members = snapshot ? groupedProjects(snapshot) : [];

    return {
      manage:
        dialog?._tag === "Manage" &&
        Component.child(ManageGroups, {
          props: { kind: "project", groups, members },
          onEmit: { Closed: () => Message.ClosedDialog() },
        }),
      editor:
        dialog?._tag === "Edit" &&
        Component.child(GroupEditor, {
          key: dialog.group?.id ?? "new",
          props: { kind: "project", group: dialog.group, groups, members },
          onEmit: {
            Closed: () => Message.ClosedDialog(),
            Deleted: () => Message.ClosedDialog(),
          },
        }),
    };
  },
}).make({
  init: () => ({ ...stop, menu: null, dialog: null, filter: "", sidebar: false, collapsed: [] }),
  onPropsChange: (props, prev) =>
    props.reveal?.sequence !== prev.reveal?.sequence
      ? Message.Revealed()
      : props.panel !== prev.panel
        ? Message.ChangedPanel()
        : undefined,
  update: {
    Opened: ($, event) => $.evolve({ ...stop, menu: null, sidebar: false }).emit(event),
    OpenedMenu: ($, { kind, id, x, y }) => $.evolve({ menu: { kind, id, x, y } }),
    ClosedMenu: ($) => $.evolve({ menu: null }),
    OpenedDialog: ($, { dialog }) => $.evolve({ dialog, menu: null }),
    ClosedDialog: ($) => $.evolve({ dialog: null }),
    StartedDrag: ($, { id }) => $.evolve({ dragging: id, menu: null }),
    EndedDrag: ($) => $.evolve(stop),
    DraggedOver: ($, { id }) => $.evolve({ dropId: $.model.dragging ? id : null }),
    Dropped: ($, { id }) => {
      const { dragging } = $.model;
      const { snapshot, blocked } = $.props;

      if (!dragging || !snapshot || blocked) {
        return $.evolve(stop);
      }

      const current = snapshot.directory.appearances.find((a) => a.projectId === dragging);
      const groupId = id || null;

      if ((current?.groupId ?? null) === groupId) {
        return $.evolve(stop);
      }

      return $.evolve(stop).emit(
        Events.Submitted({
          submission: Submission.Directory({
            change: {
              _tag: "SetAppearance",
              projectId: dragging,
              icon: current?.icon ?? null,
              revision: current?.revision ?? 0,
              groupId,
            },
          }),
        }),
      );
    },
    ToggledSidebar: ($) => $.evolve({ sidebar: !$.model.sidebar }),
    ToggledGroup: ($, { id }) =>
      $.evolve({
        collapsed: $.model.collapsed.includes(id)
          ? $.model.collapsed.filter((item) => item !== id)
          : [...$.model.collapsed, id],
      }),
    Filtered: ($, { filter }) => $.evolve({ filter, sidebar: true }),
    ChangedPanel: ($) => $.evolve({ sidebar: false }),
    Revealed: ($) =>
      $.evolve({
        filter: "",
        sidebar: false,
        collapsed: $.model.collapsed.filter((id) => id !== $.props.reveal?.groupId),
      }),
  },
  view: (h, state) => {
    const { snapshot } = h.props;

    if (!snapshot) {
      return h.div();
    }

    const model = { ...state, ...h.props };

    return h.div(
      projectMenu(h, model.menu, snapshot, {
        opened: Message.Opened,
        editGroup: (group) => Message.OpenedDialog({ dialog: { _tag: "Edit", group } }),
        manageGroups: Message.OpenedDialog({ dialog: { _tag: "Manage" } }),
        closed: Message.ClosedMenu(),
      }),
      sidebar(h, model, snapshot),
      h.children.manage(),
      h.children.editor(),
    );
  },
});
