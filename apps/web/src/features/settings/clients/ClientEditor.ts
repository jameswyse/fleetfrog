import { Array as Arr, Effect, Redacted, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { ClientFailure, clientFailure } from "#/rpc/clientFailure.ts";
import { OwnerClient } from "#/rpc/OwnerClient.ts";
import { mcpPath } from "@fleetfrog/protocol/dashboard/clientApi";
import { ClientGrant, ClientLabel, GrantChange } from "@fleetfrog/protocol/dashboard/clientGrants";
import { ProjectSnapshot } from "@fleetfrog/protocol/projects";

import { projectName } from "../../projects/projectLabels.ts";
import { action, choice, control, panel, primary } from "./accessStyles.ts";
import { accessSummary } from "./clientAccess.ts";

import type { ClientError } from "#/rpc/OwnerClient.ts";

export const ClientTask = Schema.TaggedUnion({
  Connect: { id: ClientGrant.fields.id },
  Edit: { grant: ClientGrant },
  Revoke: { grant: ClientGrant },
});
export type ClientTask = typeof ClientTask.Type;

const Token = Schema.Redacted(Schema.String);
const Scope = Schema.Literals(["all", "selected"]);

const Stage = Schema.TaggedUnion({
  Editing: { validate: Schema.Boolean },
  Review: { change: Schema.Redacted(GrantChange), saving: Schema.Boolean },
  Issued: { id: Schema.String, token: Token, visible: Schema.Boolean },
});

const Model = Schema.Struct({
  label: Schema.String,
  scope: Scope,
  selected: Schema.Array(Schema.String),
  historyRead: Schema.Boolean,
  stage: Stage,
});
type Model = typeof Model.Type;
const validName = Schema.is(Schema.toType(ClientLabel));
const editing = Stage.cases.Editing.make({ validate: false });

export const ClientMessage = UiSchema.TaggedEnum({
  Named: { label: Schema.String },
  ChoseScope: { scope: Scope },
  CheckedProject: { id: Schema.String, checked: Schema.Boolean },
  CheckedHistory: { checked: Schema.Boolean },
  Submitted: {},
  Back: {},
  Confirmed: {},
  Issued: { id: Schema.String, token: Token },
  ToggledToken: {},
  Saved: {},
  Failed: { reason: ClientFailure },
  Closed: {},
});

export const ClientEvents = UiSchema.TaggedEnum({
  Closed: { notice: Schema.String },
  Denied: {},
});

export class SaveAccess extends Command.Service<SaveAccess>()("ClientEditor/save", {
  args: { owner: Schema.String, change: Schema.Redacted(GrantChange) },
  success: ClientMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      OwnerClient,
      (api) =>
        ({ owner, change }): Effect.Effect<typeof ClientMessage.Type> => {
          const input = Redacted.value(change);

          const onFailure = (error: ClientError) =>
            ClientMessage.Failed({ reason: clientFailure(error) });

          return api
            .write(owner, ({ request }): Effect.Effect<typeof ClientMessage.Type, ClientError> => {
              if (input._tag === "IssueReader") {
                const { _tag, ...payload } = input;

                return request((client) => client(_tag, payload)).pipe(
                  Effect.map(({ id, token }) => ClientMessage.Issued({ id, token })),
                );
              }

              const { _tag, ...payload } = input;

              return request((client) => client(_tag, payload)).pipe(
                Effect.as(ClientMessage.Saved()),
              );
            })
            .pipe(Effect.catch((error) => Effect.succeed(onFailure(error))));
        },
    ),
  );
}

const heading = Html.ref("Client access heading", "h2");
const nameField = Html.ref("Client name", "input");
const scopeField = Html.ref("Selected projects", "input");
const tokenField = Html.ref("Reader token", "input");

export const focusEditor = HtmlCommand.focus(heading, () => Component.noop);
export const focusClientName = HtmlCommand.focus(nameField, () => Component.noop);
export const focusSelection = HtmlCommand.focus(scopeField, () => Component.noop);
export const selectToken = HtmlCommand.select(tokenField, () => Component.noop);

function start(task: ClientTask): Model {
  const client = task._tag === "Connect" ? null : task.grant;
  const projects = client?.projects ?? "all";

  return {
    label: client?.label ?? "",
    scope: projects === "all" ? "all" : "selected",
    selected: projects === "all" ? [] : projects,
    historyRead: client?.historyRead ?? false,
    stage:
      task._tag === "Revoke"
        ? {
            _tag: "Review",
            change: Redacted.make({
              _tag: "Revoke",
              id: task.grant.id,
              revision: task.grant.revision,
            }),
            saving: false,
          }
        : editing,
  };
}

const field =
  "mt-1 block min-h-11 w-full rounded-md border border-ink-muted bg-surface px-3 text-base sm:text-sm";

const cancelled = ClientMessage.Closed();

type H = Html.H<typeof ClientMessage.Type>;

function form(h: H, model: Model, data: ProjectSnapshot | null, client: ClientGrant | null) {
  const validate = model.stage._tag === "Editing" && model.stage.validate;
  const labelError = validate && !validName(model.label.trim());
  const missing = validate && model.scope === "selected" && !model.selected.length;

  const ids = new Set([
    ...(data?.projects.map((p) => p.projectId) ?? []),
    ...model.selected,
    ...(client && client.projects !== "all" ? client.projects : []),
  ]);

  return h.form
    .attr("novalidate", "")
    .class("space-y-5")
    .on("submit", ClientMessage.Submitted())
    .children(
      h.div.children(
        h.label.class("font-medium").children(
          "Client name",
          h.input
            .ref(nameField)
            .class(field)
            .attrs({
              type: "text",
              name: "client-name",
              autocomplete: "off",
              required: "",
              placeholder: "Work laptop",
              "aria-invalid": labelError ? "true" : undefined,
              "aria-describedby": labelError ? "client-name-error" : "client-name-help",
            })
            .value(model.label)
            .on("input", ({ value }) => ClientMessage.Named({ label: value })),
        ),
        h.p
          .class("mt-1 text-ink-muted")
          .attr("id", "client-name-help")
          .children("Required. Use up to 100 characters. Leave secrets out."),
        labelError &&
          h.p
            .attr("id", "client-name-error")
            .class("mt-1 text-danger")
            .children("Enter a name of 1 to 100 characters without control characters."),
      ),
      client?.access === "edit"
        ? h.p.children(
            client.signedIn
              ? "This client can edit all current and future projects and save to the Library. To limit it, revoke its access and connect it again."
              : "This client can edit all current and future projects and save to the Library. To limit it, revoke its access and connect a reader.",
          )
        : h.fieldset.class("min-w-0").children(
            h.legend.class("font-semibold").children("Projects this reader can see"),
            h.label.class(choice).children(
              h.input
                .class(control)
                .attrs({ type: "radio", name: "project-scope", value: "all" })
                .checked(model.scope === "all")
                .on("change", ClientMessage.ChoseScope({ scope: "all" })),
              "All current and future projects",
            ),
            h.label.class(choice).children(
              h.input
                .ref(scopeField)
                .class(control)
                .attrs({
                  type: "radio",
                  name: "project-scope",
                  value: "selected",
                  "aria-invalid": missing ? "true" : undefined,
                  "aria-describedby": missing ? "project-selection-error" : undefined,
                })
                .checked(model.scope === "selected")
                .on("change", ClientMessage.ChoseScope({ scope: "selected" })),
              "Selected projects only",
            ),
            missing &&
              h.p
                .attr("id", "project-selection-error")
                .class("text-danger")
                .children("Select at least one project."),
            model.scope === "selected" &&
              h.div.class("ml-2 border-l border-line pl-4").children(
                !data &&
                  h.p
                    .class("text-ink-muted")
                    .children(
                      "Project names are unavailable. You can remove existing projects or cancel and refresh to try again.",
                    ),
                data &&
                  !ids.size &&
                  h.p
                    .class("text-ink-muted")
                    .children("Create a project first to limit access to it."),
                Array.from(ids, (id) =>
                  h.label
                    .key(id)
                    .class(choice)
                    .children(
                      h.input
                        .class(control)
                        .attrs({ type: "checkbox", name: "project", value: id })
                        .checked(model.selected.includes(id))
                        .on("change", ({ checked }) =>
                          ClientMessage.CheckedProject({ id, checked }),
                        ),
                      h.span.children(projectName(data, id)),
                    ),
                ),
              ),
            h.p
              .class("mt-2 text-ink-muted")
              .children(
                model.scope === "all"
                  ? "Readers see project references, linked folders and every reported copy of a linked repository. They also see the hostname, operating system, hardware, online status and latest reading of every machine."
                  : "Readers see project references, linked folders and every reported copy of a linked repository. They also see the hostname, operating system, hardware, online status and latest reading of each machine that has one of these.",
              ),
          ),
      client
        ? h.div.class("border-t border-line pt-3").children(
            h.label.class(choice + " font-medium").children(
              h.input
                .class(control)
                .attrs({ type: "checkbox", name: "history" })
                .checked(model.historyRead)
                .on("change", ({ checked }) => ClientMessage.CheckedHistory({ checked })),
              "Allow reading sessions",
            ),
            h.p
              .class("text-ink-muted")
              .children(
                "Includes prompts, tool results and usage. Access to sessions in all projects also shares your Claude Code, Codex and Grok Build plan limits, credits and spending. Readers need access to every project the hub recorded for a session. Older hubs kept only the original and current projects.",
              ),
          )
        : h.p
            .class("text-ink-muted")
            .children("Session access is off by default. You can allow it later in Edit access."),
      h.div
        .class("flex flex-wrap gap-2")
        .children(
          h.button.class(primary).attr("type", "submit").children("Review access"),
          h.button.class(action).attr("type", "button").on("click", cancelled).children("Cancel"),
        ),
    );
}

export const ClientEditor = Html.component({
  name: "ClientEditor",
  props: Schema.Struct({
    owner: Schema.String,
    origin: Schema.String,
    task: ClientTask,
    data: Schema.NullOr(ProjectSnapshot),
  }),
  model: Model,
  message: ClientMessage,
  events: ClientEvents,
})
  .make({
    init: ($) => $.set(start($.props.task)).run(focusEditor),
    update: {
      Named: ($, { label }) => $.evolve({ label }),
      ChoseScope: ($, { scope }) => $.evolve({ scope }),
      CheckedProject: ($, { id, checked }) =>
        $.evolve({
          selected: checked
            ? Arr.append($.model.selected, id)
            : $.model.selected.filter((item) => item !== id),
        }),
      CheckedHistory: ($, { checked }) => $.evolve({ historyRead: checked }),
      Submitted: ($) => {
        const { task } = $.props;
        const { scope, selected, historyRead, stage } = $.model;

        if (stage._tag !== "Editing" || task._tag === "Revoke") {
          return $.model;
        }

        const label = $.model.label.trim();

        if (!validName(label)) {
          return $.evolve({ stage: { _tag: "Editing", validate: true } }).run(focusClientName);
        }

        const projects = scope === "all" ? "all" : selected;

        if (projects !== "all" && !Arr.isReadonlyArrayNonEmpty(projects)) {
          return $.evolve({ stage: { _tag: "Editing", validate: true } }).run(focusSelection);
        }

        const change: GrantChange =
          task._tag === "Connect"
            ? { _tag: "IssueReader", id: task.id, label, projects }
            : {
                _tag: "Update",
                label,
                projects,
                historyRead,
                id: task.grant.id,
                revision: task.grant.revision,
              };

        return $.evolve({
          label,
          stage: { _tag: "Review", saving: false, change: Redacted.make(change) },
        }).run(focusEditor);
      },
      Back: ($) => $.evolve({ stage: editing }).run(focusEditor),
      Confirmed: ($) => {
        const { stage } = $.model;

        return stage._tag !== "Review" || stage.saving
          ? $.model
          : $.evolve({ stage: { ...stage, saving: true } }).run(
              SaveAccess.make({ owner: $.props.owner, change: stage.change }),
            );
      },
      Issued: ($, { id, token }) =>
        $.evolve({ stage: { _tag: "Issued", id, token, visible: false } }).run(focusEditor),
      ToggledToken: ($) => {
        const { stage } = $.model;

        if (stage._tag !== "Issued") {
          return $.model;
        }

        const updated = $.evolve({ stage: { ...stage, visible: !stage.visible } });

        return stage.visible ? updated : updated.run(selectToken);
      },
      Saved: ($) =>
        $.emit(
          ClientEvents.Closed({
            notice:
              $.props.task._tag === "Revoke" ? "Client access revoked." : "Client access updated.",
          }),
        ),
      Failed: ($, { reason }) => {
        if (reason === "Denied") {
          return $.emit(ClientEvents.Denied());
        }

        if (reason === "Conflict") {
          return $.emit(
            ClientEvents.Closed({
              notice:
                $.props.task._tag === "Connect"
                  ? `Client ID ${$.props.task.id} is already in use. Check the client list before connecting another reader.`
                  : "This client changed elsewhere. Check its current access before editing again.",
            }),
          );
        }

        if (reason === "Invalid") {
          return $.emit(
            ClientEvents.Closed({
              notice: "The hub rejected this change. Check the client name and projects.",
            }),
          );
        }

        const notice =
          $.props.task._tag === "Connect"
            ? `The hub didn't confirm whether it connected this reader. If you see client ID ${$.props.task.id} in the list, revoke it before trying again.`
            : "The hub didn't confirm the change. Check the current client access before trying again.";

        return $.emit(ClientEvents.Closed({ notice }));
      },
      Closed: ($) =>
        $.emit(
          ClientEvents.Closed({
            notice: $.model.stage._tag === "Issued" ? "Reader connected." : "",
          }),
        ),
    },
    view: (h, model) => {
      const { task, data, origin } = h.props;
      const { stage } = model;
      const client = task._tag === "Connect" ? null : task.grant;

      const title = h.h2
        .ref(heading)
        .attr("tabindex", "-1")
        .class("scroll-mt-56 text-lg font-semibold lg:scroll-mt-20");

      const box = h.section.class(panel + " mx-auto max-w-xl space-y-4");

      if (stage._tag === "Issued") {
        return box.children(
          title.children("Save your reader token"),
          h.p.children(
            `Use this token for ${model.label}. You won't be able to see it again after you leave this page. Keep it out of prompts and source files.`,
          ),
          h.div.children(
            h.label.class("font-medium").children(
              "MCP address",
              h.input
                .class(field + " font-mono")
                .attrs({
                  type: "text",
                  autocomplete: "off",
                  readonly: "",
                  spellcheck: "false",
                  translate: "no",
                  "aria-describedby": "mcp-address-help",
                })
                .value(origin + mcpPath),
            ),
            h.p
              .attr("id", "mcp-address-help")
              .class("mt-1 text-ink-muted")
              .children(
                "Add this address to an MCP client as a remote HTTP server, with the token as its bearer token.",
              ),
          ),
          h.p.children(
            "To use fleetfrog-cli instead, set ",
            h.code.attr("translate", "no").children("FLEETFROG_PROJECTS_TOKEN"),
            " in its private environment.",
          ),
          h.p.children(
            "This client can't read sessions yet. To let it search earlier work, choose Done, then Edit access, and select Allow reading sessions.",
          ),
          h.code.class("block text-xs text-ink-muted").children("Client ID ", stage.id),
          stage.visible &&
            h.label.class("block font-medium").children(
              "Reader token",
              h.input
                .ref(tokenField)
                .class(field + " font-mono")
                .attrs({
                  type: "text",
                  autocomplete: "off",
                  readonly: "",
                  spellcheck: "false",
                  translate: "no",
                })
                .value(Redacted.value(stage.token)),
            ),
          h.div.class("flex flex-wrap gap-2").children(
            h.button
              .class(action)
              .on("click", ClientMessage.ToggledToken())
              .children(stage.visible ? "Hide token" : "Show token"),
            h.button.class(primary).on("click", cancelled).children("Done"),
          ),
        );
      }

      if (stage._tag === "Editing") {
        return box.children(
          title.children(client ? "Edit access" : "Connect a reader"),
          client && h.code.class("block text-xs text-ink-muted").children(client.id),
          form(h, model, data, client),
        );
      }

      const change = Redacted.value(stage.change);
      const revoke = change._tag === "Revoke";

      const summary = accessSummary(
        {
          projects: revoke ? (client?.projects ?? "all") : change.projects,
          access: client?.access ?? "read",
          historyRead: model.historyRead,
        },
        data,
      );

      const name = model.label || "Unnamed client";
      const verb = revoke ? "Revoke access" : client ? "Save access" : "Create token";

      return box.children(
        title.children(revoke ? `Revoke access for ${name}?` : `Review access for ${name}`),
        h.code.class("block text-xs text-ink-muted").children(change.id),
        h.div
          .class("space-y-1")
          .children(
            h.p.class("font-medium").children(summary.role, " · ", summary.history),
            h.p.children(summary.projects),
          ),
        h.p
          .class("text-ink-muted")
          .children(
            revoke
              ? client?.signedIn
                ? "Every agent using this client will lose access. To use it again, you'll need to connect it again. Projects, Library items and collected sessions will stay on the hub."
                : "Every agent using this token will lose access. You can't restore the token. Projects, Library items and collected sessions will stay on the hub."
              : model.historyRead
                ? "Every agent using this client can search and read conversations, tool results and usage in these projects."
                : "No sessions or token counts will be shared.",
          ),
        h.div.class("flex flex-wrap items-center gap-2").children(
          !revoke &&
            h.button
              .class(action)
              .disabled(stage.saving)
              .on("click", ClientMessage.Back())
              .children("Back"),
          h.button.class(action).disabled(stage.saving).on("click", cancelled).children("Cancel"),
          h.button
            .class(
              revoke
                ? "min-h-10 rounded-md bg-danger-soft px-4 font-semibold text-danger"
                : primary,
            )
            .attr("aria-disabled", stage.saving ? "true" : "false")
            .on("click", ClientMessage.Confirmed())
            .children(verb),
        ),
        h.p
          .attr("role", "status")
          .class("empty:sr-only")
          .children(stage.saving ? "Saving access…" : ""),
      );
    },
  })
  .pipe(Component.provide(SaveAccess.layer));
