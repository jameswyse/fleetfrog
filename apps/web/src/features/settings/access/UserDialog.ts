import { Array, Effect, Option, Redacted, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { ChevronDown } from "lucide";

import { sessionFailure } from "#/features/account/signInFailures.ts";
import { Hub } from "#/rpc/Hub.ts";
import { SessionService } from "#/rpc/SessionService.ts";
import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { Icon } from "#/ui/Icon.ts";
import { TextField } from "#/ui/TextField.ts";
import {
  DisplayName,
  Email,
  minimumPasswordLength,
  Password,
  Role,
  User,
  UserId,
} from "@fleetfrog/protocol/domain/user";

import { decodeEmail, FieldError, messageFor, validateFields, type Field } from "./userForm.ts";

export const UserAction = Schema.TaggedUnion({
  Setup: { user: Schema.NullOr(User), signInOn: Schema.Boolean },
  Add: { passwordsOn: Schema.Boolean },
  Edit: { user: User, isMe: Schema.Boolean, roleFromGroup: Schema.NullOr(Schema.String) },
  Password: { user: User },
  Delete: { user: User },
});
type Action = typeof UserAction.Type;

const Secret = Schema.Redacted(Schema.String);
const identity = { email: Email, displayName: DisplayName };

const Change = Schema.TaggedUnion({
  EnablePasswords: { ...identity, password: Secret },
  Create: { ...identity, role: Role, password: Schema.NullOr(Secret) },
  Update: { ...identity, role: Role, userId: UserId },
  SetPassword: { userId: UserId, password: Secret },
  Delete: { userId: UserId },
});

const Message = UiSchema.TaggedEnum({
  Submitted: { change: Change },
  InvalidFields: { errors: Schema.NonEmptyArray(FieldError) },
  Failed: { message: Schema.String },
  Saved: {},
  Cancelled: {},
});

const Events = UiSchema.TaggedEnum({ Closed: { deleted: Schema.Boolean } });
export class SaveUser extends Command.Service<SaveUser>()("web/SaveUser", {
  args: { change: Change },
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const hub = yield* Hub;
      const session = yield* SessionService;

      return ({ change }) => {
        const request = Change.match(change, {
          EnablePasswords: (input) => session.changeMethods(input),
          Create: ({ displayName, email, role, password }) =>
            hub
              .write((client) =>
                client.CreateUser({
                  displayName,
                  email,
                  role,
                  password: password === null ? null : Redacted.value(password),
                }),
              )
              .pipe(Effect.asVoid),
          Update: ({ userId, displayName, email, role }) =>
            hub.write((client) => client.UpdateUser({ userId, displayName, email, role })),
          SetPassword: ({ userId, password }) =>
            hub.write((client) =>
              client.SetUserPassword({ userId, password: Redacted.value(password) }),
            ),
          Delete: ({ userId }) => hub.write((client) => client.DeleteUser({ userId })),
        });

        return request.pipe(
          Effect.match({
            onFailure: (error) =>
              Message.Failed({
                message:
                  error._tag === "HubRequestFailed" || error._tag === "HubRequestUnconfirmed"
                    ? error.message
                    : sessionFailure(error, "changeMethods"),
              }),
            onSuccess: () => Message.Saved(),
          }),
        );
      };
    }),
  );
}

const refs = {
  displayName: Html.ref("Name", "input"),
  email: Html.ref("Email", "input"),
  password: Html.ref("Password", "input"),
  confirm: Html.ref("Confirm", "input"),
};

function roleLock(action: Extract<Action, { _tag: "Edit" }>) {
  if (action.roleFromGroup !== null) {
    return `Members of the ${action.roleFromGroup} group at the provider are admins, checked at each sign-in.`;
  }

  return action.isMe ? "You can't change your own role." : null;
}

function submit(action: Action, { entries, fields }: Html.SubmitPayload) {
  if (action._tag === "Delete") {
    return Message.Submitted({ change: { _tag: "Delete", userId: action.user.id } });
  }

  const values = new FormData();

  for (const [name, value] of entries) {
    values.append(name, value);
  }

  const required: Record<typeof action._tag, ReadonlyArray<Field>> = {
    Setup: ["displayName", "email", "password", "confirm"],
    Add: ["displayName", "email", "password"],
    Edit: ["displayName", "email"],
    Password: ["password"],
  };

  const errors = validateFields(values, required[action._tag], {
    passwordOptional: action._tag === "Add" && !action.passwordsOn,
  });

  if (Array.isArrayNonEmpty(errors)) {
    return Message.InvalidFields({ errors });
  }

  const invalid = Message.Failed({
    message: "Check the details: a name is at most 80 characters, a password at most 256.",
  });

  const raw = fields.password ?? "";

  if (raw !== "" && !Schema.is(Password)(raw)) {
    return invalid;
  }

  const password = Redacted.make(raw);

  if (action._tag === "Password") {
    return Message.Submitted({ change: { _tag: "SetPassword", userId: action.user.id, password } });
  }

  const email = decodeEmail(fields.email);

  const displayName =
    action._tag === "Edit" && action.user.displayNameFromProvider
      ? action.user.displayName
      : (fields.displayName ?? "").trim();

  if (Option.isNone(email) || !Schema.is(DisplayName)(displayName)) {
    return invalid;
  }

  const details = { email: email.value, displayName };

  if (action._tag === "Setup") {
    return Message.Submitted({ change: { _tag: "EnablePasswords", ...details, password } });
  }

  const role = action._tag === "Edit" && roleLock(action) !== null ? action.user.role : fields.role;

  if (!Schema.is(Role)(role)) {
    return invalid;
  }

  return Message.Submitted({
    change:
      action._tag === "Add"
        ? { _tag: "Create", ...details, role, password: raw === "" ? null : password }
        : { _tag: "Update", ...details, userId: action.user.id, role },
  });
}

function roleField<M>(h: Html.H<M>, role: Role, reason: string | null) {
  return h.div.class("space-y-1.5").children(
    h.label.attr("for", "user-role").class("block text-sm font-medium").children("Role"),
    h.span.class("relative block").children(
      h.select
        .key(role + (reason ?? ""))
        .attrs({ id: "user-role", name: "role", "aria-describedby": "user-role-note" })
        .disabled(reason !== null)
        .class(
          "min-h-9 w-full appearance-none rounded-md border border-line bg-canvas ps-2.5 pe-8 text-sm disabled:opacity-60",
        )
        .children(
          h.option.attr("value", "user").children("User"),
          h.option
            .attrs({ value: "admin", selected: role === "admin" ? "" : undefined })
            .children("Admin"),
        ),
      Icon(
        h,
        ChevronDown,
        "pointer-events-none absolute end-2.5 top-1/2 -translate-y-1/2 text-ink-muted",
      ),
    ),
    h.p
      .attr("id", "user-role-note")
      .class("text-sm text-ink-muted")
      .children(reason ?? "Users can't use Cleanup, cleanup actions or Settings."),
  );
}

const Model = Schema.Struct({
  errors: Schema.Array(FieldError),
  failure: Schema.String,
  pending: Schema.Boolean,
});

function controls(h: Html.H<typeof Message.Type>, action: Action, model: typeof Model.Type) {
  const error = (field: Field) => messageFor(model.errors, field);
  const minimum = `At least ${minimumPasswordLength} characters.`;

  const secret = (label: string, hint: string) =>
    TextField(h, {
      label,
      name: "password",
      hint,
      error: error("password"),
      element: h.input.ref(refs.password).attrs({ type: "password", autocomplete: "new-password" }),
    });

  if (action._tag === "Delete") {
    return [
      h.p
        .attr("id", "delete-warning")
        .class("text-sm")
        .children(
          "This permanently deletes their projects and imported history from the hub and signs them out. Activity and older backups keep their records. New backups can include project data until erasure finishes. To exclude it, have the user delete each project and confirm erasure before you delete the account.",
          action.user.linkedToProvider &&
            " If they can still sign in through the provider, that creates a new account for them.",
          action.user.linkedToTailscale &&
            " If they can still sign in through Tailscale, that creates a new account for them.",
        ),
    ];
  }

  if (action._tag === "Password") {
    return [
      h.p
        .class("text-sm")
        .children(
          "They're signed out everywhere and sign in again with the new password. Share it with them, and they can change it from their profile.",
        ),
      secret("New password", minimum),
    ];
  }

  const setup = action._tag === "Setup";
  const user = action._tag === "Add" ? null : action.user;
  const locked = action._tag === "Edit" && action.user.displayNameFromProvider;
  const reason = action._tag === "Edit" ? roleLock(action) : null;

  return [
    setup &&
      h.p
        .class("text-sm")
        .children(
          action.signInOn
            ? "People can also sign in with an email address and password. Set yours now, and add accounts for others under Users."
            : "People will sign in with an email address and password. Set yours now, so you stay signed in as an admin. Everyone else is signed out, and you can add accounts for them under Users.",
        ),
    TextField(h, {
      label: setup ? "Your name" : "Name",
      name: "displayName",
      error: error("displayName"),
      hint: locked ? "Their sign-in provider sets this." : undefined,
      element: h.input.ref(refs.displayName).attrs({
        value: user?.displayName,
        autocomplete: setup ? "name" : "off",
        readonly: locked ? "" : undefined,
      }),
    }),
    TextField(h, {
      label: setup ? "Your email" : "Email",
      name: "email",
      error: error("email"),
      hint: setup
        ? "If a user already has this email, that account becomes yours and an admin."
        : undefined,
      element: h.input.ref(refs.email).attrs({
        value: user?.email,
        type: "email",
        inputmode: "email",
        "data-personal": "",
        autocomplete: setup ? "username" : "off",
      }),
    }),
    !setup && roleField(h, user?.role ?? "user", reason),
    action._tag === "Edit" &&
      reason === null &&
      h.p
        .class("text-sm text-ink-muted")
        .children("Changing their role signs them out, so they sign in again with it."),
    action._tag === "Add" &&
      (action.passwordsOn
        ? secret(
            "Password",
            minimum + " Share it with them, and they can change it from their profile.",
          )
        : secret(
            "Password (optional)",
            "Only needed for password sign-in. Leave it empty for someone who signs in through the provider.",
          )),
    setup && secret("Password", minimum),
    setup &&
      TextField(h, {
        label: "Confirm password",
        name: "confirm",
        error: error("confirm"),
        element: h.input
          .ref(refs.confirm)
          .attrs({ type: "password", autocomplete: "new-password" }),
      }),
  ];
}

export const UserDialog = Html.component({
  name: "UserDialog",
  props: Schema.Struct({ action: UserAction, unavailable: Schema.optionalKey(Schema.Boolean) }),
  model: Model,
  message: Message,
  events: Events,
  restore: false,
})
  .make({
    init: () => ({ errors: [], failure: "", pending: false }),
    update: {
      Submitted: ($, { change }) =>
        $.model.pending
          ? $.model
          : $.evolve({ pending: true, errors: [], failure: "" }).run(SaveUser.make({ change })),
      InvalidFields: ($, { errors }) =>
        $.evolve({ errors, failure: "" }).run(
          HtmlCommand.focus(refs[errors[0].field], () => Component.noop),
        ),
      Failed: ($, { message }) => $.evolve({ pending: false, failure: message, errors: [] }),
      Saved: ($) => $.emit(Events.Closed({ deleted: $.props.action._tag === "Delete" })),
      Cancelled: ($) => $.emit(Events.Closed({ deleted: false })),
    },
    view: (h, model) => {
      const { action, unavailable } = h.props;
      const { pending } = model;

      const [title, label]: readonly [string, string] = UserAction.match(action, {
        Setup: () => ["Turn on password sign-in", pending ? "Turning on…" : "Turn on"] as const,
        Add: () => ["Add a user", pending ? "Adding…" : "Add user"] as const,
        Edit: ({ user }) => ["Edit " + user.displayName, pending ? "Saving…" : "Save"] as const,
        Password: ({ user }) =>
          [
            "Set " + user.displayName + "'s password",
            pending ? "Setting…" : "Set password",
          ] as const,
        Delete: ({ user }) =>
          ["Delete " + user.displayName + "?", pending ? "Deleting…" : "Delete user"] as const,
      });

      const deleting = action._tag === "Delete";

      return Dialog(h, {
        key: "user",
        title,
        open: true,
        onClose: Message.Cancelled(),
        dismissible: !pending,
        content: [
          h.form
            .attrs({ novalidate: "", method: "post" })
            .class("space-y-4")
            .on("submit", (data) => (unavailable ? undefined : submit(action, data)))
            .children(
              ...controls(h, action, model),
              h.p
                .attr("role", "status")
                .class("text-sm text-danger empty:hidden")
                .children(
                  unavailable
                    ? "User or sign-in settings unavailable. Check the user list and try again."
                    : model.failure,
                ),
              h.div.class("flex justify-end gap-3").children(
                Button(h, { disabled: pending, onPress: Message.Cancelled() }).children("Cancel"),
                Button(h, {
                  tone: deleting ? "danger" : "primary",
                  type: "submit",
                  disabled: pending || unavailable === true,
                })
                  .attrs({ "aria-describedby": deleting ? "delete-warning" : undefined })
                  .children(label),
              ),
            ),
        ],
      });
    },
  })
  .pipe(Component.provide(SaveUser.layer));
