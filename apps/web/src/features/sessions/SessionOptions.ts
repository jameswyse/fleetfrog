import { Effect, Schema } from "effect";
import { Command, Component, UiSchema, type View } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { Ellipsis, FolderInput, Trash2 } from "lucide";

import { OwnerClient } from "#/rpc/OwnerClient.ts";
import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { Icon } from "#/ui/Icon.ts";
import { Menu } from "#/ui/Menu.ts";
import { MenuItem } from "#/ui/MenuItem.ts";
import { Select } from "#/ui/Select.ts";
import { ProjectId, SessionId, SessionOutline } from "@fleetfrog/protocol/domain/history";
import { ProjectSnapshot } from "@fleetfrog/protocol/projects";

import { historyFailure, HistoryFailure } from "../history/historyFailure.ts";
import { menuDivider, toolClass } from "../overview/overviewMenus.ts";
import { projectTitle } from "../projects/projectLabels.ts";

const Session = SessionOutline.fields.session;
const Change = Schema.Literals(["Move", "Delete"]);

const Message = UiSchema.TaggedEnum({
  ToggledMenu: { open: Schema.Boolean },
  Proposed: { change: Change },
  ClosedMenu: { change: Change },
  ChoseProject: { project: Schema.String },
  Cancelled: {},
  Confirmed: {},
  Saved: {},
  Refused: { reason: HistoryFailure },
});

type Message = typeof Message.Type;

const Events = UiSchema.TaggedEnum({ Moved: {}, Deleted: {}, Outdated: {} });

export class ChangeSession extends Command.Service<ChangeSession>()("Sessions/change", {
  args: {
    owner: Schema.String,
    session: SessionId,
    from: Schema.NullOr(ProjectId),
    project: Schema.NullOr(ProjectId),
  },
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      OwnerClient,
      (api) =>
        ({ owner, session, from, project }) =>
          api
            .write(owner, ({ request }) =>
              request<unknown>((client) =>
                project === null
                  ? client("Purge", { session })
                  : client("Move", { session, from, project }),
              ),
            )
            .pipe(
              Effect.match({
                onSuccess: () => Message.Saved(),
                onFailure: (error) => Message.Refused({ reason: historyFailure(error) }),
              }),
            ),
    ),
  );
}

const optionsButton = Html.ref("Session options", "button");

const refusals = {
  Move: {
    Denied: "The hub refused this move. Close this and reload the page.",
    Invalid: "The hub refused this move. Choose another project.",
    Conflict: "The session changed elsewhere. Check its current project before moving it again.",
    Unavailable:
      "The hub didn’t confirm the move. Check the session’s current project before trying again.",
  },
  Delete: {
    Denied: "The hub refused to delete this session. Close this and reload the page.",
    Invalid: "The hub refused to delete this session. Close this and reload the page.",
    Conflict: "The session changed elsewhere. Close this and check it before deleting it.",
    Unavailable: "The hub didn’t confirm the deletion. Trying again sends the same request.",
  },
} satisfies Record<typeof Change.Type, Record<typeof HistoryFailure.Type, string>>;

export const SessionOptions = Html.component({
  name: "SessionOptions",
  props: Schema.Struct({
    owner: Schema.String,
    id: SessionId,
    session: Session,
    snapshot: Schema.NullOr(ProjectSnapshot),
  }),
  model: Schema.Struct({
    menu: Schema.Boolean,
    change: Schema.NullOr(Change),
    project: Schema.String,
    saving: Schema.Boolean,
    refused: Schema.NullOr(HistoryFailure),
  }),
  message: Message,
  events: Events,
  restore: false,
})
  .make({
    init: () => ({ menu: false, change: null, project: "", saving: false, refused: null }),
    update: {
      ToggledMenu: ($, { open }) => $.evolve({ menu: open }),
      Proposed: ($, { change }) =>
        $.evolve({ menu: false }).run(
          HtmlCommand.focus(optionsButton, () => Message.ClosedMenu({ change })),
        ),
      ClosedMenu: ($, { change }) =>
        $.evolve({ change, project: "", saving: false, refused: null }),
      ChoseProject: ($, { project }) => $.evolve({ project }),
      Cancelled: ($) => ($.model.saving ? $.model : $.evolve({ change: null })),
      Confirmed: ($) => {
        const { owner, id, session } = $.props;
        const { change, project, saving } = $.model;

        if (change === null || saving || (change === "Move" && project === "")) {
          return $.model;
        }

        return $.evolve({ saving: true, refused: null }).run(
          ChangeSession.make({
            owner,
            session: id,
            from: session.project,
            project: change === "Move" ? project : null,
          }),
        );
      },
      Saved: ($) =>
        $.evolve({ change: null, saving: false }).emit(
          $.model.change === "Move" ? Events.Moved() : Events.Deleted(),
        ),
      Refused: ($, { reason }) =>
        $.model.change === "Move"
          ? $.evolve({ saving: false, refused: reason }).emit(Events.Outdated())
          : $.evolve({ saving: false, refused: reason }),
    },
    view: (h, { menu, change, project, saving, refused }) => {
      const { id, session, snapshot } = h.props;
      const { folder, matchedProject, requiredProjects, nativeSession, tool } = session;

      const name = (projectId: string | null) => {
        if (projectId === null) {
          return "No project";
        }

        const found = snapshot?.projects.find((item) => item.projectId === projectId);

        return snapshot && found ? projectTitle(snapshot, found) : "Unknown project";
      };

      const destinations = (snapshot?.projects ?? [])
        .filter(({ projectId }) => projectId !== session.project)
        .map(({ projectId }) => ({ id: projectId, name: name(projectId) }))
        .toSorted((left, right) => left.name.localeCompare(right.name));

      const facts = [
        ...(folder === null ? [] : [{ label: "Folder", value: folder }]),
        { label: "FleetFrog session ID", value: id },
        ...(tool === "claude-code"
          ? [{ label: "Claude Code session ID", value: nativeSession }]
          : []),
      ];

      const dialog = (
        title: string,
        confirm: string,
        tone: "primary" | "danger",
        ...content: ReadonlyArray<View.Content<Message> | false>
      ) =>
        Dialog(h, {
          key: title,
          title,
          open: true,
          onClose: Message.Cancelled(),
          dismissible: !saving,
          content: [
            h.form
              .on("submit", Message.Confirmed())
              .class("space-y-4 text-sm")
              .children(
                ...content,
                refused !== null &&
                  change !== null &&
                  h.p
                    .attr("role", "alert")
                    .class("text-danger")
                    .children(refusals[change][refused]),
                h.div.class("flex flex-wrap justify-end gap-2").children(
                  Button(h, { disabled: saving, onPress: Message.Cancelled() }).children("Cancel"),
                  Button(h, {
                    type: "submit",
                    tone,
                    disabled: saving,
                    focusableWhenDisabled: true,
                  }).children(
                    saving ? "Saving…" : refused === "Unavailable" ? "Try again" : confirm,
                  ),
                ),
              ),
          ],
        });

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
              h.dl
                .class("space-y-2 px-3 py-2 text-[0.8125rem]")
                .children(
                  facts.map(({ label, value }) =>
                    h.div
                      .key(label)
                      .children(
                        h.dt.class("text-ink-muted").children(label),
                        h.dd
                          .attr("dir", "ltr")
                          .class("font-mono text-xs break-all select-all")
                          .children(value),
                      ),
                  ),
                ),
              h.div
                .class(menuDivider)
                .children(
                  session.parent === null &&
                    destinations.length > 0 &&
                    MenuItem(
                      h,
                      FolderInput,
                      session.project === null ? "Move to a project…" : "Move to another project…",
                      Message.Proposed({ change: "Move" }),
                    ),
                  MenuItem(h, Trash2, "Delete session…", Message.Proposed({ change: "Delete" })),
                ),
            ),
          ],
        }),
        change === "Move" &&
          dialog(
            "Move session",
            "Move session",
            "primary",
            h.div.class("space-y-1.5").children(
              h.label
                .attr("for", "session-destination")
                .class("block font-medium")
                .children("Project"),
              Select(h, {
                element: h.select
                  .attrs({ id: "session-destination", required: "" })
                  .value(project)
                  .on("change", ({ value }) => Message.ChoseProject({ project: value })),
                children: [
                  h.option.attrs({ value: "", disabled: "" }).children("Choose a project"),
                  ...destinations.map((item) =>
                    h.option.key(item.id).attr("value", item.id).children(item.name),
                  ),
                ],
              }),
            ),
            h.p.children(
              session.project === null
                ? "This session has no project. Its subagents, token counts and later events move with it."
                : `This session is in ${name(session.project)}. Its subagents, token counts and later events move with it.`,
            ),
            h.p
              .class("text-ink-muted")
              .children(
                `${
                  matchedProject === null
                    ? "New sessions from the same folder still have no project."
                    : `New sessions from the same folder still go to ${name(matchedProject)}.`
                } Clients need access to every project this session has been in, even if you move it back.`,
              ),
            requiredProjects.length > 1 &&
              h.p
                .class("text-ink-muted")
                .children(
                  `That’s ${new Intl.ListFormat().format(requiredProjects.map(name))} so far.`,
                ),
          ),
        change === "Delete" &&
          dialog(
            "Delete session",
            "Delete session",
            "danger",
            h.p.children(
              "This permanently deletes the session, its subagents and their token counts from the hub, and stops them from being collected again.",
            ),
            h.p
              .class("text-ink-muted")
              .children(
                "The copy on its machine stays, and older backups can still contain it. Afterwards, download the deletion receipts from Access and deletions and keep them outside your backups, so a restored hub can apply the deletion.",
              ),
          ),
      );
    },
  })
  .pipe(Component.provide(ChangeSession.layer));
