import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { Ellipsis, FilePen, FolderInput, Trash2 } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { agentNames } from "#/ui/agentNames.ts";
import { Icon } from "#/ui/Icon.ts";
import { Menu } from "#/ui/Menu.ts";
import { MenuItem } from "#/ui/MenuItem.ts";
import { Count } from "@fleetfrog/protocol/domain/count";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { menuDivider, toolClass } from "../overview/overviewMenus.ts";
import { EditedFilesDialog } from "./EditedFilesDialog.ts";
import { ownSessionId } from "./ownSessionId.ts";
import { ChangedSession, SessionChange, SessionChangeDialog } from "./SessionChangeDialog.ts";
import { deleteSessionLabel, editedFilesLabel, moveSessionLabel } from "./sessionMenu.ts";

const isMachineId = Schema.is(MachineId);

const Message = UiSchema.TaggedEnum({
  ToggledMenu: { open: Schema.Boolean },
  RequestedFiles: {},
  OpenedFiles: {},
  ClosedFiles: {},
  Proposed: { change: SessionChange },
  ClosedMenu: { change: SessionChange },
  Closed: {},
  Moved: {},
  Deleted: {},
  Outdated: {},
});

const Events = UiSchema.TaggedEnum({ Moved: {}, Deleted: {}, Outdated: {} });

const optionsButton = Html.ref("Session options", "button");

export const SessionOptions = Html.component({
  name: "SessionOptions",
  props: Schema.Struct({ ...ChangedSession, purges: Count }),
  model: Schema.Struct({
    menu: Schema.Boolean,
    files: Schema.Boolean,
    change: Schema.NullOr(SessionChange),
  }),
  message: Message,
  events: Events,
}).make({
  init: () => ({ menu: false, files: false, change: null }),
  update: {
    ToggledMenu: ($, { open }) => $.evolve({ menu: open }),
    RequestedFiles: ($) =>
      $.evolve({ menu: false }).run(HtmlCommand.focus(optionsButton, () => Message.OpenedFiles())),
    OpenedFiles: ($) => $.evolve({ files: true }),
    ClosedFiles: ($) => $.evolve({ files: false }),
    Proposed: ($, { change }) =>
      $.evolve({ menu: false }).run(
        HtmlCommand.focus(optionsButton, () => Message.ClosedMenu({ change })),
      ),
    ClosedMenu: ($, { change }) => $.evolve({ change }),
    Closed: ($) => $.evolve({ change: null }),
    Moved: ($) => $.evolve({ change: null }).emit(Events.Moved()),
    Deleted: ($) => $.evolve({ change: null }).emit(Events.Deleted()),
    Outdated: ($) => $.emit(Events.Outdated()),
  },
  view: (h, { menu, files, change }) => {
    const { purges, ...changed } = h.props;
    const { owner, id, session, snapshot } = changed;
    const { folder, nativeSession, tool } = session;

    const ownId = ownSessionId(tool, nativeSession);
    const move = moveSessionLabel(session, snapshot);

    const facts = [
      ...(folder === null ? [] : [{ label: "Folder", value: folder }]),
      { label: "FleetFrog session ID", value: id },
      ...(ownId === null || ownId === String(id)
        ? []
        : [{ label: `${agentNames[tool]} session ID`, value: ownId }]),
    ];

    return h.div.class("contents").children(
      Menu(h, {
        key: "options",
        label: "Session options",
        triggerRef: optionsButton,
        open: menu,
        onOpenChange: (open) => Message.ToggledMenu({ open }),
        trigger: [Icon(h, Ellipsis)],
        triggerClass: toolClass(menu),
        content: [
          h.div.children(
            h.dl.class("space-y-2 px-3 py-2 text-[0.8125rem]").children(
              facts.map(({ label, value }) =>
                h.div.key(label).children(
                  h.dt.class("text-ink-muted").children(label),
                  h.dd
                    .attr("dir", "ltr")
                    .class("font-mono text-xs break-all select-all")
                    .children(value),
                  value === folder &&
                    isMachineId(session.machine) &&
                    h.dd.children(
                      h.a
                        .attr(
                          "href",
                          AppRoute.Sessions.href({
                            search: {
                              machines: [session.machine],
                              folder,
                              ...(session.repository !== null && {
                                repository: session.repository,
                              }),
                            },
                          }),
                        )
                        .class("inline-block py-1 text-accent-text hover:underline")
                        .children("Sessions in this folder"),
                    ),
                ),
              ),
            ),
            h.div
              .class(menuDivider)
              .children(
                MenuItem(h, FilePen, editedFilesLabel, Message.RequestedFiles()),
                move !== null &&
                  MenuItem(h, FolderInput, move, Message.Proposed({ change: "Move" })),
                MenuItem(h, Trash2, deleteSessionLabel, Message.Proposed({ change: "Delete" })),
              ),
          ),
        ],
      }),
      files &&
        EditedFilesDialog(h, {
          key: "files",
          props: { owner, purges, session: id },
          onEmit: { Closed: () => Message.ClosedFiles() },
        }),
      change !== null &&
        SessionChangeDialog(h, {
          key: change,
          props: { ...changed, unloaded: null, change },
          onEmit: {
            Closed: () => Message.Closed(),
            Moved: () => Message.Moved(),
            Deleted: () => Message.Deleted(),
            Outdated: () => Message.Outdated(),
            Retried: () => Message.Outdated(),
          },
        }),
    );
  },
});
