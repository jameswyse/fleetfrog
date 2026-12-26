import { Array, Effect, Option, Redacted, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { SessionService } from "#/rpc/SessionService.ts";
import { Button, Spinner } from "#/ui/Button.ts";
import { CopyIconButton } from "#/ui/CopyIconButton.ts";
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

const containerCommand = "fleetfrog-hub set-up-code";
const setUpCodeCommand = `docker compose exec hub ${containerCommand}`;

const Field = Schema.Literals(["code", ...UserField.literals]);
type Field = typeof Field.Type;

const FieldError = Schema.Struct({ field: Field, message: Schema.String });

const request = {
  code: Schema.String,
  displayName: Schema.optionalKey(DisplayName),
  email: Email,
  password: Schema.Redacted(Schema.String),
};

const Message = UiSchema.TaggedEnum({
  Submitted: request,
  InvalidFields: { errors: Schema.NonEmptyArray(FieldError) },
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
            onFailure: (error) =>
              Message.InvalidFields({
                errors: [
                  {
                    field:
                      error._tag === "SessionFailure" && error.reason === "NoAccount"
                        ? "email"
                        : "code",
                    message: sessionFailure(error, "login"),
                  },
                ],
              }),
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

function submit(newHub: boolean, { entries, fields }: Html.SubmitPayload) {
  const values = new FormData();

  for (const [name, value] of entries) {
    values.append(name, value);
  }

  const displayName = (fields.displayName ?? "").trim();

  const asked =
    newHub || displayName !== ""
      ? UserField.literals
      : UserField.literals.filter((field) => field !== "displayName");

  const errors = [
    ...(fields.code?.trim() ? [] : [{ field: "code" as const, message: "Enter the set-up code." }]),
    ...validateFields(values, asked, { passwordOptional: false }),
  ];

  if (Array.isArrayNonEmpty(errors)) {
    return Message.InvalidFields({ errors });
  }

  return Message.Submitted({
    code: fields.code ?? "",
    ...(displayName !== "" && { displayName }),
    email: Option.getOrThrow(decodeEmail(fields.email)),
    password: Redacted.make(fields.password ?? ""),
  });
}

export const SetUpPage = Html.component({
  name: "SetUpPage",
  props: Schema.Struct({ newHub: Schema.Boolean }),
  model: Schema.Struct({
    errors: Schema.Array(FieldError),
    pending: Schema.Boolean,
  }),
  message: Message,
})
  .make({
    init: () => ({ errors: [], pending: false }),
    update: {
      Submitted: ($, input) =>
        $.model.pending ? $.model : $.evolve({ pending: true, errors: [] }).run(SetUp.make(input)),
      InvalidFields: ($, { errors }) =>
        $.evolve({ pending: false, errors }).run(focus(errors[0].field)),
      SignedIn: ($) => $.model,
    },
    view: (h, { errors, pending }) => {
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
          h.div.class("space-y-3 text-sm text-ink-muted").children(
            h.p(
              h.props.newHub
                ? "Nobody can sign in to this hub yet. A set-up code creates the first admin account. To get one, run this on the hub's machine, in the folder with compose.yaml:"
                : "A set-up code makes you an admin and sets your password. To get one, run this on the hub's machine, in the folder with compose.yaml:",
            ),
            h.div
              .class(
                "flex items-center justify-between gap-2 rounded-md border border-line bg-canvas py-1.5 ps-3 pe-1.5",
              )
              .children(
                h.code
                  .attrs({ dir: "ltr", translate: "no" })
                  .class("min-w-0 font-mono text-xs text-ink select-all")
                  .children(setUpCodeCommand),
                CopyIconButton(h, {
                  key: "copy-command",
                  props: { label: "Copy command", text: setUpCodeCommand },
                }),
              ),
            h.p(
              "In a tool such as Portainer, run ",
              h.code
                .attrs({ dir: "ltr", translate: "no" })
                .class("font-mono text-xs text-ink")
                .children(containerCommand),
              " in the hub container's console.",
            ),
          ),
          h.form
            .attrs({ novalidate: "", method: "post" })
            .class("space-y-4")
            .on("submit", (payload) => submit(h.props.newHub, payload))
            .children(
              field("code", "Set-up code", {
                autocomplete: "off",
                autocapitalize: "characters",
                spellcheck: "false",
              }),
              field(
                "displayName",
                "Your name",
                { autocomplete: "name" },
                h.props.newHub ? undefined : "Only needed for a new account.",
              ),
              field(
                "email",
                "Your email",
                {
                  type: "email",
                  inputmode: "email",
                  autocomplete: "username",
                  "data-personal": "",
                },
                h.props.newHub
                  ? undefined
                  : "If you already have an account, use its email address.",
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
          !h.props.newHub &&
            h.a
              .attr("href", AppRoute.Login.href())
              .class(
                "flex min-h-10 items-center justify-center text-sm font-medium text-accent-text underline-offset-4 hover:underline",
              )
              .children("Sign in instead"),
        ],
      });
    },
  })
  .pipe(Component.provide(SetUp.layer));
