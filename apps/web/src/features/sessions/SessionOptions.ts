import { Effect, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { Command, Component, UiSchema, type View } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { Ellipsis, FilePen, FolderInput, Trash2 } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { ClientFailure, clientFailure } from "#/rpc/clientFailure.ts";
import { OwnerClient, type ClientError } from "#/rpc/OwnerClient.ts";
import { agentNames } from "#/ui/agentNames.ts";
import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { Icon } from "#/ui/Icon.ts";
import { Menu } from "#/ui/Menu.ts";
import { MenuItem } from "#/ui/MenuItem.ts";
import { plural } from "#/ui/plural.ts";
import { Select } from "#/ui/Select.ts";
import { HistoryChange } from "@fleetfrog/protocol/dashboard/history";
import { isWithin } from "@fleetfrog/protocol/domain/cloneDestination";
import { Count } from "@fleetfrog/protocol/domain/count";
import { SessionId, SessionOutline } from "@fleetfrog/protocol/domain/history";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { linkedFolders, ProjectCommand, ProjectSnapshot } from "@fleetfrog/protocol/projects";

import { menuDivider, toolClass } from "../overview/overviewMenus.ts";
import { projectTitleById } from "../projects/projectLabels.ts";
import { repositoriesWithoutProject } from "../projects/repositoriesWithoutProject.ts";
import { EditedFilesDialog } from "./EditedFilesDialog.ts";

const isMachineId = Schema.is(MachineId);

const Session = SessionOutline.fields.session;
const Change = Schema.Literals(["Move", "Delete"]);

const Message = UiSchema.TaggedEnum({
  ToggledMenu: { open: Schema.Boolean },
  RequestedFiles: {},
  OpenedFiles: {},
  ClosedFiles: {},
  Proposed: { change: Change },
  ClosedMenu: { change: Change },
  ChoseProject: { project: Schema.String },
  ToggledLink: { linking: Schema.Boolean },
  Refreshed: {},
  Cancelled: {},
  Confirmed: {},
  Saved: {},
  Refused: { reason: ClientFailure },
});

type Message = typeof Message.Type;

const Events = UiSchema.TaggedEnum({ Moved: {}, Deleted: {}, Outdated: {} });

const Write = Schema.Union([
  Schema.TaggedStruct("Purge", HistoryChange.Purge.fields),
  Schema.TaggedStruct("Move", HistoryChange.Move.fields),
  ProjectCommand.cases.Link,
]);

class ChangeSession extends Command.Service<ChangeSession>()("Sessions/change", {
  args: { owner: Schema.String, write: Write },
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      OwnerClient,
      (api) =>
        ({ owner, write }) =>
          api
            .write(owner, ({ request, save }): Effect.Effect<unknown, ClientError> => {
              switch (write._tag) {
                case "Link":
                  return save(write);

                case "Move": {
                  const { _tag, ...move } = write;

                  return request((client) => client(_tag, move));
                }

                case "Purge": {
                  const { _tag, ...purge } = write;

                  return request((client) => client(_tag, purge));
                }

                default: {
                  const _exhaustive: never = write;

                  return _exhaustive;
                }
              }
            })
            .pipe(
              Effect.match({
                onSuccess: () => Message.Saved(),
                onFailure: (error) => Message.Refused({ reason: clientFailure(error) }),
              }),
            ),
    ),
  );
}

function repositoryToLink({
  session,
  snapshot,
}: {
  readonly session: typeof Session.Type;
  readonly snapshot: ProjectSnapshot | null;
}) {
  if (session.project !== null || snapshot === null) {
    return null;
  }

  const { folder, machine, repository } = session;

  const placedByFolder = snapshot.projects
    .flatMap(linkedFolders)
    .some(
      ({ machineId, path }) => machineId === machine && folder !== null && isWithin(folder, path),
    );

  return placedByFolder
    ? null
    : (repositoriesWithoutProject(snapshot).find(({ key }) => key === repository) ?? null);
}

function hasMoved({
  model,
  props,
}: {
  readonly model: { readonly change: typeof Change.Type | null; readonly project: string };
  readonly props: { readonly session: typeof Session.Type };
}) {
  return model.change === "Move" && props.session.project === model.project;
}

function newCommand() {
  return { linkId: SecureRandom.uuidV4Unsafe(), commandId: SecureRandom.uuidV4Unsafe() };
}

export function describeCopies(otherCopies: number) {
  return plural(otherCopies, "other copy", "other copies");
}

const optionsButton = Html.ref("Session options", "button");

const refusals = {
  Move: {
    Denied: "The hub refused this move. Close this and reload the page.",
    Invalid: "The hub refused this move. Choose another project.",
    Conflict:
      "The session or project changed elsewhere. Check the session’s current project before moving it again.",
    Unavailable:
      "The hub didn’t confirm the move. Check the session’s current project before trying again.",
  },
  Delete: {
    Denied: "The hub refused to delete this session. Close this and reload the page.",
    Invalid: "The hub refused to delete this session. Close this and reload the page.",
    Conflict: "The session’s copies changed. Check what this deletes, then try again.",
    Unavailable: "The hub didn’t confirm the deletion. Trying again sends the same request.",
  },
} satisfies Record<typeof Change.Type, Record<typeof ClientFailure.Type, string>>;

export const SessionOptions = Html.component({
  name: "SessionOptions",
  props: Schema.Struct({
    owner: Schema.String,
    purges: Count,
    id: SessionId,
    session: Session,
    otherCopies: Count,
    snapshot: Schema.NullOr(ProjectSnapshot),
  }),
  model: Schema.Struct({
    menu: Schema.Boolean,
    files: Schema.Boolean,
    change: Schema.NullOr(Change),
    project: Schema.String,
    linking: Schema.Boolean,
    linkId: Schema.String,
    commandId: Schema.String,
    saving: Schema.Boolean,
    refused: Schema.NullOr(ClientFailure),
  }),
  message: Message,
  events: Events,
})
  .make({
    init: () => ({
      menu: false,
      files: false,
      change: null,
      project: "",
      linking: true,
      linkId: "",
      commandId: "",
      saving: false,
      refused: null,
    }),
    onPropsChange: () => Message.Refreshed(),
    update: {
      ToggledMenu: ($, { open }) => $.evolve({ menu: open }),
      RequestedFiles: ($) =>
        $.evolve({ menu: false }).run(
          HtmlCommand.focus(optionsButton, () => Message.OpenedFiles()),
        ),
      OpenedFiles: ($) => $.evolve({ files: true }),
      ClosedFiles: ($) => $.evolve({ files: false }),
      Proposed: ($, { change }) =>
        $.evolve({ menu: false }).run(
          HtmlCommand.focus(optionsButton, () => Message.ClosedMenu({ change })),
        ),
      ClosedMenu: ($, { change }) =>
        $.evolve({
          change,
          project: "",
          linking: true,
          saving: false,
          refused: null,
        }),
      ChoseProject: ($, { project }) => $.evolve({ project, ...newCommand(), refused: null }),
      ToggledLink: ($, { linking }) => $.evolve({ linking, refused: null }),
      Refreshed: ($) =>
        $.model.refused !== null && hasMoved($)
          ? $.evolve({ change: null }).emit(Events.Moved())
          : $.model,
      Cancelled: ($) => ($.model.saving ? $.model : $.evolve({ change: null })),
      Confirmed: ($) => {
        const { owner, id, session, otherCopies } = $.props;
        const { change, project, linking, linkId, commandId, saving } = $.model;

        if (change === null || saving || (change === "Move" && project === "")) {
          return $.model;
        }

        const repository = linking ? repositoryToLink($.props) : null;

        const write: typeof Write.Type =
          change === "Delete"
            ? { _tag: "Purge", session: id, otherCopies }
            : repository === null
              ? { _tag: "Move", session: id, from: session.project, project }
              : {
                  _tag: "Link",
                  projectId: project,
                  commandId,
                  linkId,
                  key: repository.key,
                  purpose: "",
                };

        return $.evolve({ saving: true, refused: null }).run(ChangeSession.make({ owner, write }));
      },
      Saved: ($) =>
        $.evolve({ change: null, saving: false }).emit(
          $.model.change === "Move" ? Events.Moved() : Events.Deleted(),
        ),
      Refused: ($, { reason }) => {
        if (hasMoved($)) {
          return $.evolve({ change: null, saving: false }).emit(Events.Moved());
        }

        const next = $.evolve({
          saving: false,
          refused: reason,
          ...(reason !== "Unavailable" && newCommand()),
        });

        return $.model.change === "Move" || reason === "Conflict"
          ? next.emit(Events.Outdated())
          : next;
      },
    },
    view: (h, { menu, files, change, project, linking, saving, refused }) => {
      const { owner, purges, id, session, otherCopies, snapshot } = h.props;
      const copies = otherCopies === 1 ? "other copy" : describeCopies(otherCopies);
      const repository = repositoryToLink(h.props);
      const { folder, matchedProject, requiredProjects, nativeSession, tool } = session;

      const name = (projectId: string | null) =>
        projectId === null ? "No project" : projectTitleById(snapshot, projectId);

      const destinations = (snapshot?.projects ?? [])
        .filter(({ projectId }) => projectId !== session.project)
        .map(({ projectId }) => ({ id: projectId, name: name(projectId) }))
        .toSorted((left, right) => left.name.localeCompare(right.name));

      const facts = [
        ...(folder === null ? [] : [{ label: "Folder", value: folder }]),
        { label: "FleetFrog session ID", value: id },
        ...(nativeSession !== String(id)
          ? [
              {
                label: ["deepseek", "pi", "opencode", "kimi-code"].includes(tool)
                  ? `${agentNames[tool]} recording key`
                  : `${agentNames[tool]} session ID`,
                value: tool === "grok-build" ? `agent-${nativeSession}` : nativeSession,
              },
            ]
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
                              search: { machines: [session.machine], folder },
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
                  MenuItem(h, FilePen, "Edited files…", Message.RequestedFiles()),
                  (session.startedBy?.kind !== "subagent" || session.startedBy.session === null) &&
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
        files &&
          EditedFilesDialog(h, {
            key: "files",
            props: { owner, purges, session: id },
            onEmit: { Closed: () => Message.ClosedFiles() },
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
                  .disabled(saving)
                  .on("change", ({ value }) => Message.ChoseProject({ project: value })),
                children: [
                  h.option.attrs({ value: "", disabled: "" }).children("Choose a project"),
                  ...destinations.map((item) =>
                    h.option.key(item.id).attr("value", item.id).children(item.name),
                  ),
                ],
              }),
            ),
            repository !== null &&
              h.div.class("space-y-1.5").children(
                h.label.class("flex cursor-pointer items-start gap-2.5 font-medium").children(
                  h.input
                    .attrs({ type: "checkbox", "aria-describedby": "session-repository" })
                    .class("mt-0.5 size-4 shrink-0 accent-accent")
                    .checked(linking)
                    .disabled(saving)
                    .on("change", ({ checked }) => Message.ToggledLink({ linking: checked })),
                  h.span
                    .class("min-w-0 wrap-anywhere")
                    .children(`Link ${repository.label} to this project`),
                ),
                h.p
                  .attr("id", "session-repository")
                  .class("ps-6.5 text-ink-muted")
                  .children(
                    "Its other sessions without a project join too, and so do new ones. If you unlink it later, they leave.",
                  ),
              ),
            h.p.children(
              session.project === null
                ? "This session has no project. "
                : `This session is in ${name(session.project)}. `,
              otherCopies === 0
                ? "Its subagents, token counts and later events move with it."
                : `Its ${copies}, subagents, token counts and later events move with it.`,
            ),
            h.p
              .class("text-ink-muted")
              .children(
                `${
                  matchedProject !== null
                    ? `New sessions from the same folder still go to ${name(matchedProject)}. `
                    : repository !== null && linking
                      ? ""
                      : "New sessions from the same folder still have no project. "
                }Clients need access to every project this session has been in, even if you move it back.`,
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
              otherCopies === 0
                ? "The hub permanently deletes this session, its subagents and their token counts. It won't collect them again."
                : `The hub permanently deletes this session and its ${copies}, with their subagents and token counts. It won't collect them again.`,
            ),
            h.p
              .class("text-ink-muted")
              .children(
                otherCopies === 0
                  ? "The original stays on the machine. Restoring an older backup brings the session back."
                  : "The originals stay on the machine. Restoring an older backup brings the sessions back.",
              ),
          ),
      );
    },
  })
  .pipe(Component.provide(ChangeSession.layer));
