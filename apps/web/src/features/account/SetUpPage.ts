import { Array, Effect, Option, Redacted, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { SessionService } from "#/rpc/SessionService.ts";
import { Button, Spinner } from "#/ui/Button.ts";
import { TextField } from "#/ui/TextField.ts";
import { DisplayName, Email, minimumPasswordLength } from "@fleetfrog/protocol/domain/user";

import {
  decodeEmail,
  Field as UserField,
  messageFor,
  validateFields,
} from "../settings/access/userForm.ts";
import { SignedOutPage } from "./SignedOutPage.ts";
import { sessionFailure } from "./signInFailures.ts";

const Field = Schema.Literals(["code", ...UserField.literals]);
type Field = typeof Field.Type;

const FieldError = Schema.Struct({ field: Field, message: Schema.String });

const request = {
  code: Schema.String,
  displayName: DisplayName,
  email: Email,
  password: Schema.Redacted(Schema.String),
};

const Message = UiSchema.TaggedEnum({
  Submitted: request,
  InvalidFields: { errors: Schema.NonEmptyArray(FieldError) },
  Failed: { message: Schema.String },
  SignedIn: {},
});

class SetUp extends Command.Service<SetUp>()("web/SetUp", { args: request, success: Message }) {
  static readonly layer = this.toLayer(
    Effect.map(
      SessionService,
      (session) => (input) =>
        session.setUp(input).pipe(
          Effect.match({
            onSuccess: () => Message.SignedIn(),
            onFailure: (error) => Message.Failed({ message: sessionFailure(error, "login") }),
          }),
        ),
    ),
  );
}

const refs = {
  code: Html.ref("Code", "input"),
  displayName: Html.ref("Name", "input"),
  email: Html.ref("Email", "input"),
  password: Html.ref("Password", "input"),
  confirm: Html.ref("Confirm", "input"),
};

const focus = (field: Field) => HtmlCommand.focus(refs[field], () => Component.noop);

function submit({ entries, fields }: Html.SubmitPayload) {
  const values = new FormData();

  for (const [name, value] of entries) {
    values.append(name, value);
  }

  const errors = [
    ...(fields.code?.trim() ? [] : [{ field: "code" as const, message: "Enter the set-up code." }]),
    ...validateFields(values, UserField.literals, { passwordOptional: false }),
  ];

  if (Array.isArrayNonEmpty(errors)) {
    return Message.InvalidFields({ errors });
  }

  const displayName = (fields.displayName ?? "").trim();
  const email = decodeEmail(fields.email);

  if (Option.isNone(email) || !Schema.is(DisplayName)(displayName)) {
    return Message.InvalidFields({
      errors: [{ field: "displayName", message: "Use up to 80 characters." }],
    });
  }

  return Message.Submitted({
    code: fields.code ?? "",
    displayName,
    email: email.value,
    password: Redacted.make(fields.password ?? ""),
  });
}

export const SetUpPage = Html.component({
  name: "SetUpPage",
  props: Schema.Struct({ newHub: Schema.Boolean }),
  model: Schema.Struct({
    errors: Schema.Array(FieldError),
    failure: Schema.String,
    pending: Schema.Boolean,
  }),
  message: Message,
})
  .make({
    init: () => ({ errors: [], failure: "", pending: false }),
    update: {
      Submitted: ($, input) =>
        $.model.pending
          ? $.model
          : $.evolve({ pending: true, errors: [], failure: "" }).run(SetUp.make(input)),
      InvalidFields: ($, { errors }) =>
        $.evolve({ errors, failure: "" }).run(focus(errors[0].field)),
      Failed: ($, { message }) => $.evolve({ pending: false, failure: message }).run(focus("code")),
      SignedIn: ($) => $.model,
    },
    view: (h, { errors, failure, pending }) => {
      const command = h.code.class("font-mono text-ink").children("fleetfrog-hub set-up-code");

      const field = (
        name: Field,
        label: string,
        attributes: Parameters<Html.H<typeof Message.Type>["input"]["attrs"]>[0],
        hint?: string,
      ) =>
        TextField(h, {
          name,
          label,
          hint,
          error: messageFor(errors, name),
          element: h.input.ref(refs[name]).attrs(attributes),
        });

      return SignedOutPage(h, {
        title: "Set up your account",
        children: [
          h.p
            .class("text-sm text-ink-muted")
            .children(
              ...(h.props.newHub
                ? [
                    "Nobody can sign in to this hub yet. Copy the set-up code from the hub's log to create the first admin account.",
                  ]
                : [
                    "Run ",
                    command,
                    " in the hub's container to get a code. It makes you an admin and sets your password.",
                  ]),
            ),
          h.form
            .attrs({ novalidate: "", method: "post" })
            .class("space-y-4")
            .on("submit", submit)
            .children(
              h.p.attr("role", "alert").class("text-sm text-danger empty:hidden").children(failure),
              field("code", "Set-up code", {
                autocomplete: "off",
                autocapitalize: "characters",
                spellcheck: "false",
              }),
              field("displayName", "Your name", { autocomplete: "name" }),
              field(
                "email",
                "Your email",
                {
                  type: "email",
                  inputmode: "email",
                  autocomplete: "username",
                  "data-personal": "",
                },
                "If you already have an account, use its email address.",
              ),
              field(
                "password",
                "Password",
                { type: "password", autocomplete: "new-password" },
                `At least ${minimumPasswordLength} characters.`,
              ),
              field("confirm", "Confirm password", {
                type: "password",
                autocomplete: "new-password",
              }),
              Button(h, {
                type: "submit",
                tone: "primary",
                disabled: pending,
                className: "min-h-10 w-full",
              }).children(pending && Spinner(h), "Set up account"),
            ),
        ],
      });
    },
  })
  .pipe(Component.provide(SetUp.layer));
