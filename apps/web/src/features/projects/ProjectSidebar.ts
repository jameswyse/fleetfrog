import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { currentFleet, fleetQuery } from "#/rpc/fleetQuery.ts";
import { PickedIcon } from "#/ui/PickedIcon.ts";
import { sharedElement } from "#/ui/sharedElement.ts";
import { sidebarList } from "#/ui/sidebarList.ts";
import { defaultProjectsView } from "@fleetfrog/protocol/domain/preferences";

import { GroupDialog, GroupDialogs } from "../groups/GroupDialogs.ts";
import { ungrouped, type OverviewSection } from "../overview/overviewSections.ts";
import { OverviewSidebar, SidebarGroup } from "../overview/OverviewSidebar.ts";
import { CurrentPreferences } from "../preferences/PreferencesService.ts";
import { ReadUsage } from "../usage/readUsage.ts";
import { recentCosts, recentUsage } from "../usage/recentCosts.ts";
import { Page, Snapshot, Submission } from "./directoryModel.ts";
import { groupedProjects } from "./projectGroupCommands.ts";
import { Menu, menuArea, projectMenu } from "./projectMenu.ts";
import { describeProjects, projectSections, type OverviewProject } from "./projectsView.ts";

const opened = { page: Page, projectId: Schema.optionalKey(Schema.String) };
const Events = UiSchema.TaggedEnum({ Opened: opened, Submitted: { submission: Submission } });

export const Message = UiSchema.TaggedEnum({
  Opened: opened,
  OpenedMenu: Menu.fields,
  ClosedMenu: {},
  StartedDrag: { id: Schema.String },
  EndedDrag: {},
  DraggedOver: { id: Schema.NullOr(Schema.String) },
  Dropped: { groupId: Schema.NullOr(Schema.String) },
  ToggledList: {},
  ToggledGroup: { id: Schema.String },
  Searched: { search: Schema.String },
  RequestedSearch: {},
  ClearedSearch: {},
  ChoseProject: {},
  OpenedProject: {},
  OpenedDialog: { dialog: GroupDialog },
  ClosedDialog: {},
});
type Message = typeof Message.Type;

const searchRef = Html.ref("Sidebar project search", "input");
const projectType = "application/x-fleetfrog-project";
const stopped = { dragging: null, over: null };

function groupOf(snapshot: Snapshot | null, projectId: string) {
  return (
    snapshot?.directory.appearances.find((item) => item.projectId === projectId)?.groupId ?? null
  );
}

function projectLink(
  h: Html.H<Message>,
  item: OverviewProject,
  { current, blocked, draggable }: { current: boolean; blocked: boolean; draggable: boolean },
) {
  const { projectId } = item.project;

  const link = h.a
    .attrs({
      href: blocked ? undefined : AppRoute.Project.href({ params: { projectId } }),
      role: blocked ? "link" : undefined,
      "aria-disabled": blocked ? "true" : undefined,
      "aria-current": current ? "page" : undefined,
      title: item.name,
    })
    .on("click", Message.ChoseProject())
    .class(
      "flex min-h-9 items-center gap-2.5 aria-disabled:opacity-70 " +
        (current ? "font-semibold " : "") +
        sidebarList.row(current),
    )
    .children(
      h.span
        .class("shared-element shrink-0")
        .onMount(sharedElement({ name: "project-icon-" + projectId }))
        .children(
          PickedIcon(h, {
            key: projectId,
            icon: item.icon,
            fallback: "project",
            className: "size-5",
          }),
        ),
      h.span
        .class("shared-element min-w-0 truncate")
        .onMount(sharedElement({ name: "project-name-" + projectId }))
        .children(item.name),
    );

  return h.li.key(projectId).children(
    menuArea(
      h,
      { kind: "project", id: projectId },
      { blocked, opened: Message.OpenedMenu },
    ).children(
      draggable && !blocked
        ? link
            .draggable({ [projectType]: projectId }, { effectAllowed: "move" })
            .on("dragstart", Message.StartedDrag({ id: projectId }))
            .on("dragend", Message.EndedDrag())
        : link.attr("draggable", "false"),
    ),
  );
}

export const ProjectSidebar = Html.component({
  name: "ProjectSidebar",
  props: Schema.Struct({
    snapshot: Schema.NullOr(Snapshot),
    projectId: Schema.String,
    owner: Schema.String,
    overviewUrl: Schema.String,
    blocked: Schema.Boolean,
  }),
  model: Schema.Struct({
    search: Schema.String,
    listed: Schema.Boolean,
    folded: Schema.Array(Schema.String),
    menu: Schema.NullOr(Menu),
    dragging: Schema.NullOr(Schema.String),
    over: Schema.NullOr(Schema.String),
    dialog: Schema.NullOr(GroupDialog),
  }),
  message: Message,
  events: Events,
  queries: {
    fleet: fleetQuery,
    preferences: { query: CurrentPreferences, args: () => ({}) },
    usage: {
      query: ReadUsage,
      args: ({ props: { owner }, queries: { preferences } }) =>
        AsyncResult.isSuccess(preferences) && preferences.value.projects.sort?.by === "cost"
          ? recentUsage(owner, "project")
          : undefined,
    },
  },
})
  .make({
    init: () => ({
      ...stopped,
      search: "",
      listed: false,
      folded: [],
      menu: null,
      dialog: null,
    }),
    onPropsChange: ({ projectId, snapshot }, previous) =>
      projectId === previous.projectId &&
      groupOf(snapshot, projectId) === groupOf(previous.snapshot, projectId)
        ? undefined
        : Message.OpenedProject(),
    update: {
      Opened: ($, event) => $.evolve({ menu: null, listed: false }).emit(event),
      OpenedMenu: ($, { kind, id, x, y }) => $.evolve({ menu: { kind, id, x, y } }),
      ClosedMenu: ($) => $.evolve({ menu: null }),
      OpenedDialog: ($, { dialog }) => $.evolve({ dialog, menu: null }),
      ClosedDialog: ($) => $.evolve({ dialog: null }),
      StartedDrag: ($, { id }) => $.evolve({ dragging: id, menu: null }),
      EndedDrag: ($) => $.evolve(stopped),
      DraggedOver: ($, { id }) => $.evolve({ over: $.model.dragging ? id : null }),
      Dropped: ($, { groupId }) => {
        const { dragging } = $.model;
        const { snapshot, blocked } = $.props;

        if (!dragging || !snapshot || blocked || groupOf(snapshot, dragging) === groupId) {
          return $.evolve(stopped);
        }

        const current = snapshot.directory.appearances.find((item) => item.projectId === dragging);

        return $.evolve(stopped).emit(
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
      ToggledList: ($) => $.evolve({ listed: !$.model.listed }),
      ToggledGroup: ($, { id }) =>
        $.evolve({
          folded: (folded) =>
            folded.includes(id) ? folded.filter((item) => item !== id) : [...folded, id],
        }),
      Searched: ($, { search }) => $.evolve({ search, listed: true }),
      RequestedSearch: ($) =>
        $.run(HtmlCommand.focus(searchRef, () => Component.noop)).run(
          HtmlCommand.select(searchRef, () => Component.noop),
        ),
      ClearedSearch: ($) =>
        $.evolve({ search: "" }).run(HtmlCommand.focus(searchRef, () => Component.noop)),
      ChoseProject: ($) => $.evolve({ listed: false }),
      OpenedProject: ($) => {
        const { snapshot, projectId } = $.props;
        const shownIn = groupOf(snapshot, projectId) ?? ungrouped;

        return $.evolve({ folded: (folded) => folded.filter((id) => id !== shownIn) });
      },
    },
    subscriptions: () => [
      HtmlSubscription.shortcuts([{ key: "/", message: Message.RequestedSearch() }]),
    ],
    view: (h, { search, listed, folded, menu, dragging, over, dialog }) => {
      const { snapshot, projectId, overviewUrl, blocked } = h.props;
      const { preferences } = h.queries;

      if (snapshot === null) {
        return h.div();
      }

      const { groups } = snapshot.directory;

      const view = AsyncResult.isSuccess(preferences)
        ? preferences.value.projects
        : defaultProjectsView;

      const grouped = view.grouped && groups.length > 0;
      const searching = search.trim() !== "";

      const listedSections = projectSections(
        snapshot,
        describeProjects(snapshot, currentFleet(h.queries.fleet), null),
        {
          selection: null,
          search,
          filters: [],
          view: { ...view, hideEmptyGroups: true },
          costs: recentCosts(h.queries.usage),
        },
      );

      const emptyTargets =
        dragging === null
          ? []
          : [...groups, null].flatMap((group) =>
              listedSections.some((section) => section.group === group)
                ? []
                : [{ group, items: [] }],
            );

      const rows = (items: ReadonlyArray<OverviewProject>) =>
        items.map((item) =>
          projectLink(h, item, {
            current: item.project.projectId === projectId,
            blocked,
            draggable: grouped,
          }),
        );

      const section = ({ group, items }: OverviewSection<OverviewProject>) => {
        const id = group?.id ?? ungrouped;

        const [heading, list] = SidebarGroup(h, {
          kind: "project",
          group,
          count: items.length,
          folded: folded.includes(id),
          searching,
          rows: rows(items),
          onToggle: Message.ToggledGroup({ id }),
        });

        return h.div
          .key(id)
          .dropTarget({ accepts: [projectType], dropEffect: "move" })
          .on("dragenter", Message.DraggedOver({ id }))
          .on("dragleave", Message.DraggedOver({ id: null }))
          .on("drop", Message.Dropped({ groupId: group?.id ?? null }))
          .attrs({
            "data-drop": over === id ? "true" : undefined,
            "data-color": group?.color ?? "none",
          })
          .class("project-group " + (group ? sidebarList.group : sidebarList.ungrouped))
          .children(
            group === null
              ? heading
              : menuArea(
                  h,
                  { kind: "group", id },
                  { blocked, opened: Message.OpenedMenu },
                ).children(heading),
            list,
          );
      };

      return h.div.children(
        projectMenu(h, menu, snapshot, {
          opened: Message.Opened,
          editGroup: (group) => Message.OpenedDialog({ dialog: { _tag: "Edit", group } }),
          manageGroups: Message.OpenedDialog({ dialog: { _tag: "Manage" } }),
          closed: Message.ClosedMenu(),
        }),
        OverviewSidebar(h, {
          kind: "project",
          overviewUrl,
          current: projectId,
          loaded: true,
          listed,
          search,
          searchRef,
          onSearch: (text) => Message.Searched({ search: text }),
          onClearSearch: Message.ClearedSearch(),
          onToggleList: Message.ToggledList(),
          sections: grouped
            ? [...listedSections, ...emptyTargets].map(section)
            : listedSections.map(({ items }) =>
                h.ul
                  .key("all")
                  .class(sidebarList.ungrouped + " " + sidebarList.rows)
                  .children(rows(items)),
              ),
        }),
        GroupDialogs(h, {
          dialog,
          kind: "project",
          groups,
          members: groupedProjects(snapshot),
          finished: Message.ClosedDialog(),
          closedEditor: Message.ClosedDialog(),
        }),
      );
    },
  })
  .pipe(Component.provide(ReadUsage.layer));
