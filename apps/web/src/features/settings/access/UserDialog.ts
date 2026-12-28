import { Array, Effect, Option, Redacted, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { sessionFailure } from "#/features/account/signInFailures.ts";
import { Hub } from "#/rpc/Hub.ts";
import { loadedValue } from "#/rpc/keepLoaded.ts";
import { SessionService } from "#/rpc/SessionService.ts";
import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { Select } from "#/ui/Select.ts";
import { TextField } from "#/ui/TextField.ts";
import {
  DisplayName,
  Email,
  minimumPasswordLength,
  Role,
  StorageAllowance,
  User,
  UserId,
} from "@fleetfrog/protocol/domain/user";

import { ReadStorage } from "../library/readUsage.ts";
import { allowanceInGb, parseAllowance, storageUsed } from "../library/storageAllowance.ts";
import { decodeEmail, Field, messageFor, validateFields } from "./userForm.ts";

export const UserAction = Schema.TaggedUnion({
  Setup: { user: User },
  Add: { passwordsOn: Schema.Boolean },
  Edit: { user: User, isMe: Schema.Boolean, roleFromGroup: Schema.NullOr(Schema.String) },
  Password: { user: User },
  UnlinkTailscale: {
    user: User,
    isMe: Schema.Boolean,
    passwordsOn: Schema.Boolean,
    providerOn: Schema.Boolean,
  },
  Delete: { user: User },
});
type Action = typeof UserAction.Type;

const Secret = Schema.Redacted(Schema.String);
const identity = { email: Email, displayName: DisplayName };

const Change = Schema.TaggedUnion({
  EnablePasswords: { ...identity, password: Secret },
  Create: {
    ...identity,
    role: Role,
    storageAllowanceBytes: StorageAllowance,
    password: Schema.NullOr(Secret),
  },
  Update: {
    email: Email,
    displayName: Schema.optionalKey(DisplayName),
    role: Role,
    storageAllowanceBytes: StorageAllowance,
    userId: UserId,
  },
  SetPassword: { userId: UserId, password: Secret },
  UnlinkTailscale: { userId: UserId },
  Delete: { userId: UserId },
});

const FieldError = Schema.Struct({
  field: Schema.Literals([...Field.literals, "allowance"]),
  message: Schema.String,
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
          Create: ({ displayName, email, role, password, storageAllowanceBytes }) =>
            hub
              .write((client) =>
                client.CreateUser({
                  displayName,
                  storageAllowanceBytes,
                  email,
                  role,
                  password: password === null ? null : Redacted.value(password),
                }),
              )
              .pipe(Effect.asVoid),
          Update: ({ _tag: _, ...input }) =>
            hub.write((client) => client.UpdateUser(input)).pipe(Effect.tap(session.refresh)),
          SetPassword: ({ userId, password }) =>
            hub.write((client) =>
              client.SetUserPassword({ userId, password: Redacted.value(password) }),
            ),
          UnlinkTailscale: ({ userId }) =>
            hub
              .write((client) => client.UnlinkTailscale({ userId }))
              .pipe(Effect.tap(session.refresh)),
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
  allowance: Html.ref("Library allowance", "input"),
  confirm: Html.ref("Confirm", "input"),
};

function roleLock(action: Extract<Action, { _tag: "Edit" }>) {
  if (action.roleFromGroup !== null) {
    return `Members of the ${action.roleFromGroup} group at the provider are admins, checked at each sign-in.`;
  }

  return action.isMe ? "You can't change your own role." : null;
}

function submit(action: Action, { entries, fields }: Html.SubmitPayload) {
  if (action._tag === "Delete" || action._tag === "UnlinkTailscale") {
    return Message.Submitted({ change: { _tag: action._tag, userId: action.user.id } });
  }

  const values = new FormData();

  for (const [name, value] of entries) {
    values.append(name, value);
  }

  const managedName = action._tag === "Edit" && action.user.displayNameFromProvider;

  const required: Record<typeof action._tag, ReadonlyArray<Field>> = {
    Setup: ["displayName", "email", "password", "confirm"],
    Add: ["displayName", "email", "password"],
    Edit: managedName ? ["email"] : ["displayName", "email"],
    Password: ["password"],
  };

  const errors = validateFields(values, required[action._tag], {
    passwordOptional: action._tag === "Add" && !action.passwordsOn,
  });

  if (Array.isArrayNonEmpty(errors)) {
    return Message.InvalidFields({ errors });
  }

  const invalid = Message.Failed({
    message: "Use up to 80 characters for the name.",
  });

  const raw = fields.password ?? "";
  const password = Redacted.make(raw);

  if (action._tag === "Password") {
    return Message.Submitted({ change: { _tag: "SetPassword", userId: action.user.id, password } });
  }

  const email = decodeEmail(fields.email);

  const displayName = (fields.displayName ?? "").trim();

  if (Option.isNone(email) || (!managedName && !Schema.is(DisplayName)(displayName))) {
    return invalid;
  }

  const details = { email: email.value, displayName };

  if (action._tag === "Setup") {
    return Message.Submitted({ change: { _tag: "EnablePasswords", ...details, password } });
  }

  const role = action._tag === "Edit" && roleLock(action) !== null ? action.user.role : fields.role;

  const storageAllowanceBytes = parseAllowance(fields.allowance ?? "");

  if (storageAllowanceBytes === undefined) {
    return Message.InvalidFields({
      errors: [
        {
          field: "allowance",
          message: "Enter a size in GB, such as 2.5, or leave it blank for unlimited storage.",
        },
      ],
    });
  }

  if (!Schema.is(Role)(role)) {
    return invalid;
  }

  return Message.Submitted({
    change:
      action._tag === "Add"
        ? {
            _tag: "Create",
            ...details,
            role,
            storageAllowanceBytes,
            password: raw === "" ? null : password,
          }
        : {
            _tag: "Update",
            email: email.value,
            ...(!managedName && { displayName }),
            userId: action.user.id,
            role,
            storageAllowanceBytes,
          },
  });
}

function roleField<M>(h: Html.H<M>, role: Role, reason: string | null) {
  return h.div.class("space-y-1.5").children(
    h.label.attr("for", "user-role").class("block text-sm font-medium").children("Role"),
    Select(h, {
      tone: "soft",
      element: h.select
        .key(role + (reason ?? ""))
        .attrs({ id: "user-role", name: "role", "aria-describedby": "user-role-note" })
        .disabled(reason !== null),
      children: [
        h.option.attr("value", "user").children("User"),
        h.option
          .attrs({ value: "admin", selected: role === "admin" ? "" : undefined })
          .children("Admin"),
      ],
    }),
    h.p
      .attr("id", "user-role-note")
      .class("text-sm text-ink-muted")
      .children(
        reason ??
          "Only admins can open Fleet, manage users and hub settings, see every audit log entry, use the archive or repos trash, and discard or delete work in repos.",
      ),
  );
}

const Model = Schema.Struct({
  errors: Schema.Array(FieldError),
  failure: Schema.String,
  pending: Schema.Boolean,
});

function controls(
  h: Html.H<typeof Message.Type>,
  action: Action,
  model: typeof Model.Type,
  used: number | undefined,
) {
  const error = (field: (typeof FieldError.Type)["field"]) => messageFor(model.errors, field);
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
      h.div
        .attr("id", "delete-warning")
        .class("space-y-3 text-sm")
        .children(
          h.p
            .class("font-medium")
            .children(
              "This signs them out and permanently deletes their projects, Library items and imported history from the hub.",
            ),
          h.p(
            "Machines that collect sessions for them stay in Fleet, but stop collecting until you remove them and pair them again.",
          ),
          h.p(
            "The audit log keeps their name, Git actions and changes to accounts and shared settings for up to a year.",
          ),
          h.p(
            "Older backups keep their records, and new ones can include project data until erasure finishes. To exclude it, have them delete each project and confirm erasure first.",
          ),
          action.user.linkedToProvider &&
            h.p(
              "If they can still sign in through the provider, that creates a new account for them.",
            ),
          action.user.linkedToTailscale &&
            h.p(
              "If they can still sign in through Tailscale, that creates a new account for them.",
            ),
        ),
    ];
  }

  if (action._tag === "UnlinkTailscale") {
    const { user, isMe, passwordsOn, providerOn } = action;

    const canStillSignIn =
      (passwordsOn && user.hasPassword) || (providerOn && user.linkedToProvider);

    return [
      h.p
        .class("text-sm")
        .children(
          isMe
            ? "This signs you out everywhere else. You can then link another Tailscale login in your profile."
            : "This signs them out everywhere. They can then link another Tailscale login in their profile.",
        ),
      !isMe &&
        !canStillSignIn &&
        h.p
          .class("text-sm")
          .children(
            passwordsOn
              ? "They'd have no other way to sign in, so set them a password first."
              : providerOn
                ? "They'd have no other way to sign in, so have them link the provider in their profile first."
                : "They'd have no other way to sign in, so turn on another sign-in method first.",
          ),
    ];
  }

  if (action._tag === "Password") {
    return [
      h.p
        .class("text-sm")
        .children("This signs them out everywhere. Share the new password with them."),
      secret("New password", minimum),
    ];
  }

  const setup = action._tag === "Setup";
  const user = action._tag === "Add" ? null : action.user;
  const allowance = user?.storageAllowanceBytes ?? null;
  const locked = action._tag === "Edit" && action.user.displayNameFromProvider;
  const reason = action._tag === "Edit" ? roleLock(action) : null;

  return [
    setup &&
      h.p
        .class("text-sm")
        .children("Set your own now. You can add accounts for others under Users."),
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
        ? "If a user already has this email, their account becomes yours and an admin."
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
      h.p.class("text-sm text-ink-muted").children("Changing their role signs them out."),
    !setup &&
      TextField(h, {
        name: "allowance",
        label: "Library allowance (GB)",
        hint: (used === undefined ? "" : storageUsed(used) + " used. ") + "Blank means unlimited.",
        error: error("allowance"),
        element: h.input.ref(refs.allowance).attrs({
          inputmode: "decimal",
          autocomplete: "off",
          value: allowance === null ? "" : allowanceInGb(allowance),
        }),
      }),
    action._tag === "Add" &&
      (action.passwordsOn
        ? secret(
            "Password",
            minimum + " Share it with them, and they can change it from their profile.",
          )
        : secret("Password (optional)", "Leave blank if they sign in through a provider.")),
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
  queries: {
    storage: {
      query: ReadStorage,
      args: ({ props: { action } }) =>
        action._tag === "Edit" ? { userId: action.user.id } : undefined,
    },
  },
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
        UnlinkTailscale: ({ user, isMe }) =>
          [
            isMe
              ? "Unlink your Tailscale login"
              : "Unlink " + user.displayName + "'s Tailscale login",
            pending ? "Unlinking…" : "Unlink Tailscale",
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
              ...controls(h, action, model, loadedValue(h.queries.storage)?.used),
              h.p
                .attr("role", "status")
                .class("text-sm text-danger empty:hidden")
                .children(
                  unavailable
                    ? "User or sign-in settings unavailable. Check the user list and try again."
                    : model.failure,
                ),
              h.div.class("flex flex-wrap justify-end gap-3").children(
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
  .pipe(Component.provide([SaveUser.layer, ReadStorage.layer]));
