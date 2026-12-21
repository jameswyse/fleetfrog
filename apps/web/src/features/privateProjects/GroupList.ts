import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { icon } from "./directoryIcons.ts";
import { Page, Snapshot, primary } from "./directoryModel.ts";
import { badge } from "./IconPicker.ts";
import { Menu, menuButton, projectMenu } from "./projectMenu.ts";

const Message = UiSchema.TaggedEnum({
  Opened: { page: Page },
  OpenedMenu: Menu.fields,
  ClosedMenu: {},
});
type Message = typeof Message.Type;

function groupSettings(h: Html.H<Message>, blocked: boolean, snapshot: Snapshot) {
  const { groups, appearances } = snapshot.directory;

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
        .on("click", Message.Opened({ page: Page.Group({ original: null, confirm: false }) }))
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
            menuButton(h, { kind: "group", id: group.id }, { blocked, opened: Message.OpenedMenu })
              .class(
                "flex min-w-0 flex-1 items-center gap-2 px-2 py-3 text-left hover:bg-ink/5 sm:gap-3 sm:px-4",
              )
              .on(
                "click",
                Message.Opened({ page: Page.Group({ original: group, confirm: false }) }),
              )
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

export const GroupList = Html.component({
  name: "GroupList",
  props: Schema.Struct({ snapshot: Snapshot, blocked: Schema.Boolean }),
  model: Schema.NullOr(Menu),
  message: Message,
  events: UiSchema.TaggedEnum({ Opened: { page: Page } }),
  restore: false,
}).make({
  init: () => null,
  update: {
    Opened: ($, event) => $.emit(event),
    OpenedMenu: (_, { kind, id, x, y }) => ({ kind, id, x, y }),
    ClosedMenu: () => null,
  },
  view: (h, menu) =>
    h.div(
      projectMenu(h, menu, h.props.snapshot, {
        groups: true,
        opened: Message.Opened,
        closed: Message.ClosedMenu(),
      }),
      groupSettings(h, h.props.blocked, h.props.snapshot),
    ),
});
