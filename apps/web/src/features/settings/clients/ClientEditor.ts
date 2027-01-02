import { Array as Arr, Effect, Equal, Redacted, Schema } from "effect";
import { Command, Component, UiSchema, type View } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { ClientFailure, clientFailure } from "#/rpc/clientFailure.ts";
import { OwnerClient } from "#/rpc/OwnerClient.ts";
import { Button } from "#/ui/Button.ts";
import { CopyButton } from "#/ui/CopyButton.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { guideLink } from "#/ui/guideLink.ts";
import { ProjectLabel, projectIcon } from "#/ui/ProjectLabel.ts";
import { mcpPath } from "@fleetfrog/protocol/dashboard/clientApi";
import { ClientGrant, ClientLabel, GrantChange } from "@fleetfrog/protocol/dashboard/clientGrants";

import { Snapshot } from "../../projects/directoryModel.ts";
import { projectTitleById } from "../../projects/projectLabels.ts";
import { choice, control } from "./accessStyles.ts";
import { fleetChoice, settingsChoice, skillsChoice } from "./settingsChoice.ts";

import type { ClientError } from "#/rpc/OwnerClient.ts";

export const ClientTask = Schema.TaggedUnion({
  Connect: { id: ClientGrant.fields.id },
  Edit: { grant: ClientGrant },
  Revoke: { grant: ClientGrant },
});
export type ClientTask = typeof ClientTask.Type;

const Scope = Schema.Literals(["all", "selected"]);

const Stage = Schema.TaggedUnion({
  Editing: { validate: Schema.Boolean },
  Saving: {},
  Issued: { token: Schema.Redacted(Schema.String), visible: Schema.Boolean },
});

const Model = Schema.Struct({
  label: Schema.String,
  scope: Scope,
  selected: Schema.Array(Schema.String),
  historyRead: Schema.Boolean,
  containersRead: Schema.Boolean,
  containerControl: Schema.Boolean,
  containerCleanup: Schema.Boolean,
  settingsWrite: Schema.Boolean,
  fleetActions: Schema.Boolean,
  skillsEdit: Schema.Boolean,
  stage: Stage,
});
type Model = typeof Model.Type;
const validName = Schema.is(Schema.toType(ClientLabel));

export const ClientMessage = UiSchema.TaggedEnum({
  Named: { label: Schema.String },
  ChoseScope: { scope: Scope },
  CheckedProject: { id: Schema.String, checked: Schema.Boolean },
  CheckedSettings: { checked: Schema.Boolean },
  CheckedFleetActions: { checked: Schema.Boolean },
  CheckedSkills: { checked: Schema.Boolean },
  CheckedContainers: { checked: Schema.Boolean },
  CheckedControl: { checked: Schema.Boolean },
  CheckedCleanup: { checked: Schema.Boolean },
  CheckedHistory: { checked: Schema.Boolean },
  Submitted: {},
  Issued: { token: Schema.Redacted(Schema.String) },
  ToggledToken: {},
  Saved: {},
  Failed: { reason: ClientFailure },
  Closed: {},
});

export const ClientResult = Schema.Struct({
  kind: Schema.Literals(["confirmed", "failed"]),
  title: Schema.String,
});

export const ClientEvents = UiSchema.TaggedEnum({
  Closed: { result: Schema.NullOr(ClientResult) },
  Denied: {},
});

const confirmed = (title: string) => ClientEvents.Closed({ result: { kind: "confirmed", title } });
const failed = (title: string) => ClientEvents.Closed({ result: { kind: "failed", title } });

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
              if (input._tag === "IssueGrant") {
                const { _tag, ...payload } = input;

                return request((client) => client(_tag, payload)).pipe(
                  Effect.map(({ token }) => ClientMessage.Issued({ token })),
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
const tokenField = Html.ref("Token", "input");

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
    containersRead: client?.containersRead ?? false,
    containerControl: client?.containerControl ?? false,
    containerCleanup: client?.containerCleanup ?? false,
    settingsWrite: client?.settingsWrite ?? false,
    fleetActions: client?.fleetActions ?? false,
    skillsEdit: client?.skillsEdit ?? false,
    stage: { _tag: "Editing", validate: false },
  };
}

const field =
  "mt-1 block min-h-11 w-full rounded-md border border-ink-muted bg-surface px-3 text-sm";

const cancelled = ClientMessage.Closed();

const fleetDetails =
  "linked folders, active repositories’ names and remotes, and every machine’s name, hardware and status";

const skillDetails = "your skills and instruction files with their unpublished changes";

type H = Html.H<typeof ClientMessage.Type>;

const showsErrors = ({ stage }: Model) => stage._tag === "Editing" && stage.validate;

function scopeChoice(
  h: H,
  {
    scope,
    chosen,
    label,
    shares,
    error,
  }: {
    readonly scope: typeof Scope.Type;
    readonly chosen: typeof Scope.Type;
    readonly label: string;
    readonly shares: string;
    readonly error?: string | false;
  },
) {
  const input = scope === "selected" ? h.input.ref(scopeField) : h.input;
  const help = `${scope}-projects-help`;

  return h.div.children(
    h.label.class(choice).children(
      input
        .class(control)
        .attrs({
          type: "radio",
          name: "project-scope",
          value: scope,
          "aria-invalid": error ? "true" : undefined,
          "aria-describedby": error ? `${error} ${help}` : help,
        })
        .checked(scope === chosen)
        .on("change", ClientMessage.ChoseScope({ scope })),
      label,
    ),
    h.p.attr("id", help).class("-mt-1.5 ps-8 text-ink-muted").children(shares),
  );
}

function projectChoices(
  h: H,
  { model, data, client }: { model: Model; data: Snapshot | null; client: ClientGrant | null },
) {
  const missing = showsErrors(model) && model.scope === "selected" && !model.selected.length;
  const chosen = model.scope;

  const ids = new Set([
    ...(data?.projects.map((p) => p.projectId) ?? []),
    ...model.selected,
    ...(client && client.projects !== "all" ? client.projects : []),
  ]);

  return h.fieldset.class("min-w-0").children(
    h.legend.class("font-medium").children("What it can read"),
    scopeChoice(h, {
      scope: "all",
      chosen,
      label: "All projects",
      shares: `Includes new projects, the whole Library, ${skillDetails}, ${fleetDetails}.`,
    }),
    scopeChoice(h, {
      scope: "selected",
      chosen,
      label: "Selected projects",
      shares:
        "Includes their Library items, linked folders and repositories, and the name, hardware and status of each machine they’re on.",
      error: missing && "project-selection-error",
    }),
    missing &&
      h.p
        .attr("id", "project-selection-error")
        .class("mt-1 ps-8 text-danger")
        .children("Select at least one project."),
    model.scope === "selected" &&
      h.div.class("ms-2 mt-2 border-s border-line ps-6").children(
        !data && h.p.class("text-ink-muted").children("Project names are unavailable."),
        data &&
          !ids.size &&
          h.p.class("text-ink-muted").children("Create a project first to limit access to it."),
        Array.from(ids, (id) =>
          h.label
            .key(id)
            .class(choice)
            .children(
              h.input
                .class(control)
                .attrs({ type: "checkbox", name: "project", value: id })
                .checked(model.selected.includes(id))
                .on("change", ({ checked }) => ClientMessage.CheckedProject({ id, checked })),
              h.span.children(
                ProjectLabel(h, id, {
                  name: projectTitleById(data, id),
                  icon: projectIcon(data, id),
                }),
                !data?.projects.some(({ projectId }) => projectId === id) && ` · ${id}`,
              ),
            ),
        ),
      ),
  );
}

function sessionChoice(h: H, { historyRead, scope }: Model) {
  return h.div.children(
    h.label.class(choice + " font-medium").children(
      h.input
        .class(control)
        .attrs({ type: "checkbox", name: "history", "aria-describedby": "history-help" })
        .checked(historyRead)
        .on("change", ({ checked }) => ClientMessage.CheckedHistory({ checked })),
      "Allow reading sessions",
    ),
    h.p
      .attr("id", "history-help")
      .class("-mt-1.5 ps-8 text-ink-muted")
      .children(
        scope === "all"
          ? "Includes prompts, tool results, usage, and your plan limits, credits and spending. The client can also refresh your plan limits."
          : "Includes prompts, tool results and usage.",
      ),
  );
}

function saveButtons(h: H, { stage }: Model, label: string, tone: "primary" | "danger") {
  const saving = stage._tag === "Saving";

  return h.div.class("flex flex-wrap items-center gap-2").children(
    Button(h, { tone, type: "submit", disabled: saving, focusableWhenDisabled: true }).children(
      label,
    ),
    Button(h, {
      tone: "quiet",
      disabled: saving,
      focusableWhenDisabled: true,
      onPress: cancelled,
    }).children("Cancel"),
    h.p
      .attr("role", "status")
      .class("empty:sr-only")
      .children(saving ? "Saving access…" : ""),
  );
}

function form(
  h: H,
  model: Model,
  data: Snapshot | null,
  client: ClientGrant | null,
  admin: boolean,
) {
  const labelError = showsErrors(model) && !validName(model.label.trim());

  return h.form
    .attr("novalidate", "")
    .class("space-y-5")
    .on("submit", ClientMessage.Submitted())
    .children(
      h.fieldset
        .class("min-w-0 space-y-5")
        .disabled(model.stage._tag === "Saving")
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
                  "aria-describedby": labelError ? "client-name-error" : undefined,
                })
                .value(model.label)
                .on("input", ({ value }) => ClientMessage.Named({ label: value })),
            ),
            labelError &&
              h.p
                .attr("id", "client-name-error")
                .class("mt-1 text-danger")
                .children("Enter a name of 1 to 100 characters without control characters."),
          ),
          client?.access === "edit"
            ? h.p
                .class("text-ink-muted")
                .children(
                  `Can edit all projects, including new ones, and read, save and archive Library items. It can move items or versions to the Trash. FleetFrog deletes them after 30 days. Earlier deletion needs your approval. It can also read ${skillDetails}, ${fleetDetails}. To limit it, revoke it, then connect it again or create a token.`,
                )
            : projectChoices(h, { model, data, client }),
          client
            ? sessionChoice(h, model)
            : h.p
                .class("text-ink-muted")
                .children(
                  "It can’t read sessions. To allow that, edit it after you create the token.",
                ),
          admin &&
            client &&
            model.scope === "all" &&
            h.label.class(choice + " font-medium").children(
              h.input
                .class(control)
                .attrs({ type: "checkbox", name: "containers" })
                .checked(model.containersRead)
                .on("change", ({ checked }) => ClientMessage.CheckedContainers({ checked })),
              "Allow reading Docker containers, images, volumes and networks",
            ),
          admin &&
            client &&
            model.scope === "all" &&
            h.label.class(choice + " font-medium").children(
              h.input
                .class(control)
                .attrs({ type: "checkbox", name: "container-control" })
                .checked(model.containerControl)
                .on("change", ({ checked }) => ClientMessage.CheckedControl({ checked })),
              "Allow reading logs, starting, stopping and restarting containers, checking images and pulling updates for approval. Includes Docker read access. Logs can contain secrets.",
            ),
          admin &&
            client &&
            model.scope === "all" &&
            h.label.class(choice + " font-medium").children(
              h.input
                .class(control)
                .attrs({ type: "checkbox", name: "container-cleanup" })
                .checked(model.containerCleanup)
                .on("change", ({ checked }) => ClientMessage.CheckedCleanup({ checked })),
              "Allow requests to delete stopped containers and unused images, networks and volumes. Includes Docker read access. You approve each request.",
            ),
          model.scope === "all" && settingsChoice(h, model, ClientMessage.CheckedSettings),
          model.scope === "all" && fleetChoice(h, model, ClientMessage.CheckedFleetActions),
          client && model.scope === "all" && skillsChoice(h, model, ClientMessage.CheckedSkills),
        ),
      saveButtons(h, model, client ? "Save access" : "Create token", "primary"),
    );
}

export const ClientEditor = Html.component({
  name: "ClientEditor",
  props: Schema.Struct({
    owner: Schema.String,
    admin: Schema.optionalKey(Schema.Boolean),
    origin: Schema.String,
    task: ClientTask,
    data: Schema.NullOr(Snapshot),
  }),
  model: Model,
  message: ClientMessage,
  events: ClientEvents,
})
  .make({
    init: ($) => start($.props.task),
    update: {
      Named: ($, { label }) => $.evolve({ label }),
      ChoseScope: ($, { scope }) =>
        $.evolve({
          scope,
          settingsWrite: scope === "all" && $.model.settingsWrite,
          containersRead: scope === "all" && $.model.containersRead,
          containerControl: scope === "all" && $.model.containerControl,
          containerCleanup: scope === "all" && $.model.containerCleanup,
          fleetActions: scope === "all" && $.model.fleetActions,
          skillsEdit: scope === "all" && $.model.skillsEdit,
        }),
      CheckedProject: ($, { id, checked }) =>
        $.evolve({
          selected: checked
            ? Arr.append($.model.selected, id)
            : $.model.selected.filter((item) => item !== id),
        }),
      CheckedSettings: ($, { checked }) => $.evolve({ settingsWrite: checked }),
      CheckedFleetActions: ($, { checked }) => $.evolve({ fleetActions: checked }),
      CheckedSkills: ($, { checked }) => $.evolve({ skillsEdit: checked }),
      CheckedContainers: ($, { checked }) =>
        $.evolve({
          containersRead: checked,
          containerControl: checked && $.model.containerControl,
          containerCleanup: checked && $.model.containerCleanup,
        }),
      CheckedControl: ($, { checked }) =>
        $.evolve({ containerControl: checked, containersRead: checked || $.model.containersRead }),
      CheckedCleanup: ($, { checked }) =>
        $.evolve({ containerCleanup: checked, containersRead: checked || $.model.containersRead }),
      CheckedHistory: ($, { checked }) => $.evolve({ historyRead: checked }),
      Submitted: ($) => {
        const { task, owner } = $.props;
        const { scope, selected, historyRead, stage } = $.model;

        if (stage._tag !== "Editing") {
          return $.model;
        }

        if (task._tag === "Revoke") {
          const { id, revision } = task.grant;

          return $.evolve({ stage: { _tag: "Saving" } }).run(
            SaveAccess.make({ owner, change: Redacted.make({ _tag: "Revoke", id, revision }) }),
          );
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
            ? {
                _tag: "IssueGrant",
                id: task.id,
                label,
                access: "read",
                projects,
                ...($.model.settingsWrite && { settingsWrite: true }),
                ...($.model.fleetActions && { fleetActions: true }),
              }
            : {
                _tag: "Update",
                label,
                projects,
                historyRead,
                ...((task.grant.containersRead || $.model.containersRead) && {
                  containersRead: $.props.admin === true && $.model.containersRead,
                  containerControl: $.props.admin === true && $.model.containerControl,
                  containerCleanup: $.props.admin === true && $.model.containerCleanup,
                }),
                ...(($.model.settingsWrite || task.grant.settingsWrite) && {
                  settingsWrite: $.model.settingsWrite,
                }),
                ...(($.model.fleetActions || task.grant.fleetActions) && {
                  fleetActions: $.model.fleetActions,
                }),
                ...(($.model.skillsEdit || task.grant.skillsEdit) && {
                  skillsEdit: $.model.skillsEdit,
                }),
                id: task.grant.id,
                revision: task.grant.revision,
              };

        return $.evolve({ stage: { _tag: "Saving" } }).run(
          SaveAccess.make({ owner, change: Redacted.make(change) }),
        );
      },
      Issued: ($, { token }) =>
        $.evolve({ stage: { _tag: "Issued", token, visible: false } }).run(focusEditor),
      ToggledToken: ($) => {
        const { stage } = $.model;

        if (stage._tag !== "Issued") {
          return $.model;
        }

        const visible = !stage.visible;
        const updated = $.evolve({ stage: { ...stage, visible } });

        return visible ? updated.run(selectToken) : updated;
      },
      Saved: ($) =>
        $.emit(confirmed($.props.task._tag === "Revoke" ? "Access revoked." : "Access saved.")),
      Failed: ($, { reason }) => {
        const { task } = $.props;

        if (reason === "Denied") {
          return $.emit(ClientEvents.Denied());
        }

        if (reason === "Conflict") {
          return $.emit(
            failed(
              task._tag === "Connect"
                ? `Client ID ${task.id} is already in use. Check the list before creating another token.`
                : "This client changed elsewhere. Check its access, then try again.",
            ),
          );
        }

        if (reason === "Invalid") {
          return $.emit(failed("A selected project no longer exists. Choose another project."));
        }

        return $.emit(
          failed(
            task._tag === "Connect"
              ? `The hub didn’t confirm whether it created this token. If client ID ${task.id} is in the list, revoke it before trying again.`
              : "The hub didn’t confirm the change. Check the client’s access before trying again.",
          ),
        );
      },
      Closed: ($) =>
        $.emit(
          $.model.stage._tag === "Issued"
            ? confirmed("Token created.")
            : ClientEvents.Closed({ result: null }),
        ),
    },
    view: (h, model) => {
      const { task, data, origin } = h.props;
      const { stage } = model;

      const initial = start(task);

      const dirty =
        stage._tag !== "Editing" ||
        !Equal.equals(
          {
            ...model,
            selected: model.scope === "all" ? [] : model.selected.toSorted(),
            stage: initial.stage,
          },
          { ...initial, selected: initial.selected.toSorted() },
        );

      const dialog = <R>(title: string, ...children: View.Children<typeof ClientMessage.Type, R>) =>
        Dialog(h, {
          key: "client",
          title,
          heading,
          open: true,
          onClose: cancelled,
          editor: true,
          dismissible: !dirty,
          returnFocus: task._tag !== "Revoke" || stage._tag !== "Saving",
          content: [h.div.class("space-y-4 text-sm wrap-anywhere").children(children)],
        });

      const readOnly = h.input.class(field + " font-mono").attrs({
        type: "text",
        autocomplete: "off",
        readonly: "",
        spellcheck: "false",
        translate: "no",
      });

      if (stage._tag === "Issued") {
        const { token, visible } = stage;

        return dialog(
          "Save your token",
          h.p.children(
            "You won’t see it again. Anyone who has it gets this access until you revoke it.",
          ),
          h.div.class("flex flex-wrap items-center gap-2").children(
            CopyButton(h, {
              key: "copy-token",
              props: {
                text: token,
                label: "Copy token",
                tone: "primary",
                whenCopied: "Copied the token",
                whenRefused: "Couldn’t copy. Show the token and copy it yourself.",
              },
            }),
            Button(h, { onPress: ClientMessage.ToggledToken() }).children(
              visible ? "Hide token" : "Show token",
            ),
          ),
          visible &&
            h.label
              .class("block font-medium")
              .children("Token", readOnly.ref(tokenField).value(Redacted.value(token))),
          h.label
            .class("block font-medium")
            .children("MCP address", readOnly.value(origin + mcpPath)),
          h.div
            .class("flex flex-wrap items-center justify-between gap-2")
            .children(
              Button(h, { onPress: cancelled }).children("Done"),
              guideLink(h, "Token setup guide", "mcp.md#use-a-token-instead"),
            ),
        );
      }

      if (task._tag === "Revoke") {
        const { id, label, signedIn } = task.grant;

        return dialog(
          `Revoke access for ${label ?? "Unnamed client"}?`,
          h.p.children(
            signedIn
              ? "Every agent using this client loses access at once, until you sign in from it again. Nothing on the hub is deleted."
              : "Every agent using this token loses access at once, and you can’t restore it. Nothing on the hub is deleted.",
          ),
          h.p
            .class("text-xs text-ink-muted")
            .children("Client ID ", h.code.attr("dir", "ltr").children(id)),
          h.form
            .on("submit", ClientMessage.Submitted())
            .children(saveButtons(h, model, "Revoke access", "danger")),
        );
      }

      const client = task._tag === "Edit" ? task.grant : null;

      return dialog(
        client ? "Edit access" : "Create a token",
        form(h, model, data, client, h.props.admin === true),
      );
    },
  })
  .pipe(Component.provide(SaveAccess.layer));
