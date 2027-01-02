import { Effect, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { Command, Component, UiSchema, type View } from "effect/ui";
import { Html } from "effect/ui/html";

import { ClientFailure, clientFailure } from "#/rpc/clientFailure.ts";
import { OwnerClient, type ClientError } from "#/rpc/OwnerClient.ts";
import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { PanelLoading } from "#/ui/Loading.ts";
import { notice } from "#/ui/notice.ts";
import { plural } from "#/ui/plural.ts";
import { Select } from "#/ui/Select.ts";
import { HistoryChange } from "@fleetfrog/protocol/dashboard/history";
import { isWithin } from "@fleetfrog/protocol/domain/cloneDestination";
import { Count } from "@fleetfrog/protocol/domain/count";
import { SessionId, SessionOutline } from "@fleetfrog/protocol/domain/history";
import { linkedFolders, ProjectCommand, ProjectSnapshot } from "@fleetfrog/protocol/projects";

import { projectTitleById } from "../projects/projectLabels.ts";
import { repositoriesWithoutProject } from "../projects/repositoriesWithoutProject.ts";
import { sessionTitle } from "./sessionsView.ts";

const Session = SessionOutline.fields.session;

export const sessionMoved = notice("session-move").confirmed("Session moved with its token counts");

export const SessionChange = Schema.Literals(["Move", "Delete"]);
export type SessionChange = typeof SessionChange.Type;

export const ChangedSession = {
  owner: Schema.String,
  id: SessionId,
  session: Session,
  otherCopies: Count,
  snapshot: Schema.NullOr(ProjectSnapshot),
};

const Message = UiSchema.TaggedEnum({
  ChoseProject: { project: Schema.String },
  ToggledLink: { linking: Schema.Boolean },
  Refreshed: {},
  Cancelled: {},
  Retried: {},
  Confirmed: {},
  Saved: {},
  Refused: { reason: ClientFailure },
});
type Message = typeof Message.Type;

const Events = UiSchema.TaggedEnum({
  Closed: {},
  Moved: {},
  Deleted: {},
  Outdated: {},
  Retried: {},
});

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
  readonly model: { readonly project: string };
  readonly props: { readonly change: SessionChange; readonly session: typeof Session.Type | null };
}) {
  return props.change === "Move" && props.session?.project === model.project;
}

function newCommand() {
  return { linkId: SecureRandom.uuidV4Unsafe(), commandId: SecureRandom.uuidV4Unsafe() };
}

export function describeCopies(otherCopies: number) {
  return plural(otherCopies, "other copy", "other copies");
}

interface Destination {
  readonly id: string;
  readonly name: string;
}

export function sessionDestinations(
  snapshot: ProjectSnapshot | null,
  project: string | null,
): ReadonlyArray<Destination> {
  return (snapshot?.projects ?? [])
    .filter(({ projectId }) => projectId !== project)
    .map(({ projectId }) => ({ id: projectId, name: projectTitleById(snapshot, projectId) }))
    .toSorted((left, right) => left.name.localeCompare(right.name));
}

const refusals = {
  Move: {
    Denied: "Couldn't move the session. Close this and reload the page.",
    Invalid: "Couldn't move the session. Choose another project.",
    Conflict:
      "The session or project changed elsewhere. Check the session’s current project before moving it again.",
    Unavailable: "Couldn't confirm the move. Check the session's project before trying again.",
  },
  Delete: {
    Denied: "The hub refused to delete this session. Close this and reload the page.",
    Invalid: "The hub refused to delete this session. Close this and reload the page.",
    Conflict: "The session’s copies changed. Check what this deletes, then try again.",
    Unavailable: "The hub didn’t confirm the deletion. Trying again sends the same request.",
  },
} satisfies Record<SessionChange, Record<typeof ClientFailure.Type, string>>;

export const SessionChangeDialog = Html.component({
  name: "SessionChangeDialog",
  props: Schema.Struct({
    ...ChangedSession,
    session: Schema.NullOr(Session),
    unloaded: Schema.NullOr(Schema.String),
    change: SessionChange,
  }),
  model: Schema.Struct({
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
      project: "",
      linking: true,
      linkId: "",
      commandId: "",
      saving: false,
      refused: null,
    }),
    onPropsChange: () => Message.Refreshed(),
    update: {
      ChoseProject: ($, { project }) => $.evolve({ project, ...newCommand(), refused: null }),
      ToggledLink: ($, { linking }) => $.evolve({ linking, refused: null }),
      Refreshed: ($) =>
        $.model.refused !== null && hasMoved($) ? $.emit(Events.Moved()) : $.model,
      Cancelled: ($) => ($.model.saving ? $.model : $.emit(Events.Closed())),
      Retried: ($) => $.emit(Events.Retried()),
      Confirmed: ($) => {
        const { owner, id, session, otherCopies, snapshot, change } = $.props;
        const { project, linking, linkId, commandId, saving } = $.model;

        if (session === null || saving || (change === "Move" && project === "")) {
          return $.model;
        }

        const repository = linking ? repositoryToLink({ session, snapshot }) : null;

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
      Saved: ($) => $.emit($.props.change === "Move" ? Events.Moved() : Events.Deleted()),
      Refused: ($, { reason }) => {
        if (hasMoved($)) {
          return $.emit(Events.Moved());
        }

        const next = $.evolve({
          saving: false,
          refused: reason,
          ...(reason !== "Unavailable" && newCommand()),
        });

        return $.props.change === "Move" || reason === "Conflict"
          ? next.emit(Events.Outdated())
          : next;
      },
    },
    view: (h, { project, linking, saving, refused }) => {
      const { session, otherCopies, snapshot, unloaded, change } = h.props;
      const title = change === "Move" ? "Move session" : "Delete session";
      const copies = otherCopies === 1 ? "other copy" : describeCopies(otherCopies);

      const frame = (content: View.Content<Message>) =>
        Dialog(h, {
          key: title,
          title,
          subject: session === null ? undefined : sessionTitle(session),
          open: true,
          onClose: Message.Cancelled(),
          dismissible: !saving,
          content: [content],
        });

      if (session === null) {
        return frame(
          unloaded === null
            ? PanelLoading(h, "Loading session…", "py-6")
            : h.div
                .key("unloaded")
                .class("space-y-3 text-sm")
                .children(
                  h.p.attr("role", "alert").children(unloaded),
                  Button(h, { onPress: Message.Retried() }).children("Try again"),
                ),
        );
      }

      const dialog = (
        tone: "primary" | "danger",
        ...content: ReadonlyArray<View.Content<Message> | false>
      ) =>
        frame(
          h.form
            .key("form")
            .on("submit", Message.Confirmed())
            .class("space-y-4 text-sm")
            .children(
              ...content,
              refused !== null &&
                h.p.attr("role", "alert").class("text-danger").children(refusals[change][refused]),
              h.div.class("flex flex-wrap justify-end gap-2").children(
                Button(h, { disabled: saving, onPress: Message.Cancelled() }).children("Cancel"),
                Button(h, {
                  type: "submit",
                  tone,
                  disabled: saving,
                  focusableWhenDisabled: true,
                }).children(saving ? "Saving…" : refused === "Unavailable" ? "Try again" : title),
              ),
            ),
        );

      if (change === "Delete") {
        return dialog(
          "danger",
          h.p.children(
            otherCopies === 0
              ? "The hub permanently deletes this session, its subagents and their token counts. It won't collect them again."
              : `The hub permanently deletes this session and its ${copies}, with their subagents and token counts. It won't collect them again.`,
          ),
          h.p
            .class("text-ink-muted")
            .children(
              otherCopies > 0
                ? "Originals still on the machine stay there. Restoring an older backup brings the sessions back."
                : session.endedShort
                  ? "The original is no longer on the machine, so the hub has the only copy. Restoring an older backup brings the session back."
                  : "The original stays on the machine. Restoring an older backup brings the session back.",
            ),
        );
      }

      const { matchedProject, requiredProjects } = session;
      const repository = repositoryToLink({ session, snapshot });

      const name = (projectId: string | null) =>
        projectId === null ? "No project" : projectTitleById(snapshot, projectId);

      return dialog(
        "primary",
        h.div.class("space-y-1.5").children(
          h.label.attr("for", "session-destination").class("block font-medium").children("Project"),
          Select(h, {
            element: h.select
              .attrs({ id: "session-destination", required: "" })
              .value(project)
              .disabled(saving)
              .on("change", ({ value }) => Message.ChoseProject({ project: value })),
            children: [
              h.option.attrs({ value: "", disabled: "" }).children("Choose a project"),
              ...sessionDestinations(snapshot, session.project).map((item) =>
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
            .children(`That’s ${new Intl.ListFormat().format(requiredProjects.map(name))} so far.`),
      );
    },
  })
  .pipe(Component.provide(ChangeSession.layer));
