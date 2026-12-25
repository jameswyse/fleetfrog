import { Effect, Equal, Option, Redacted, Schema } from "effect";
import { Command, Component, Renderer, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { Hub } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { SettingsSection } from "#/ui/SettingsSection.ts";
import { minimumPasswordLength, maximumPasswordLength } from "@fleetfrog/protocol/domain/user";

const secret = Schema.Redacted(Schema.String);
const credentials = { current: secret, next: secret };

const Message = UiSchema.TaggedEnum({
  Submitted: { ...credentials, confirm: secret },
  Changed: {},
  Failed: { message: Schema.String },
});

const form = Html.ref("ChangePassword", "form");

const ResetPasswords = Command.make("web/ResetPasswords", { args: {} }, () =>
  Effect.gen(function* () {
    const refs = yield* Renderer.Refs;
    const target = yield* refs.lookup(form);

    if (Option.isSome(target)) {
      target.value.reset();
    }
  }),
);

const refs = {
  current: Html.ref("Current", "input"),
  new: Html.ref("New", "input"),
  confirm: Html.ref("Confirm", "input"),
};

class ChangePassword extends Command.Service<ChangePassword>()("web/ChangePassword", {
  args: credentials,
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ current, next }) =>
          hub
            .write((client) =>
              client.ChangePassword({
                currentPassword: Redacted.value(current),
                newPassword: Redacted.value(next),
              }),
            )
            .pipe(
              Effect.match({
                onSuccess: () => Message.Changed(),
                onFailure: ({ message }) => Message.Failed({ message }),
              }),
            ),
    ),
  );
}

const passwordFields = [
  ["current", "Current password", "current-password"],
  ["new", "New password", "new-password"],
  ["confirm", "Confirm new password", "new-password"],
] as const;

const focus = (field: keyof typeof refs) => HtmlCommand.focus(refs[field], () => Component.noop);

export const PasswordSection = Html.component({
  name: "PasswordSection",
  props: Schema.Struct({ email: Schema.String }),
  model: Schema.Struct({
    invalid: Schema.NullOr(Schema.Literals(["current", "new", "confirm"])),
    result: Schema.String,
    pending: Schema.Boolean,
  }),
  message: Message,
})
  .make({
    init: () => ({ invalid: null, result: "", pending: false }),
    update: {
      Submitted: ($, { current, next, confirm }) => {
        if ($.model.pending) {
          return $.model;
        }

        const fail = (invalid: keyof typeof refs, result: string) =>
          $.evolve({ invalid, result }).run(focus(invalid));

        if (Redacted.value(current).length > maximumPasswordLength) {
          return fail("current", `Use at most ${maximumPasswordLength} characters.`);
        }

        if (Redacted.value(next).length > maximumPasswordLength) {
          return fail("new", `Use at most ${maximumPasswordLength} characters.`);
        }

        if (Redacted.value(next).length < minimumPasswordLength) {
          return fail("new", `Use at least ${minimumPasswordLength} characters.`);
        }

        if (!Equal.equals(next, confirm)) {
          return fail("confirm", "The new passwords don't match.");
        }

        return $.evolve({ invalid: null, result: "", pending: true }).run(
          ChangePassword.make({ current, next }),
        );
      },
      Failed: ($, { message }) =>
        $.evolve({ invalid: "current", pending: false, result: message }).run(focus("current")),
      Changed: ($) =>
        $.evolve({
          pending: false,
          result: "Password changed. You've been signed out everywhere else.",
        }).run(Command.asNoop(ResetPasswords.make({}))),
    },
    view: (h, model) =>
      SettingsSection(h, {
        title: "Password",
        children: [
          h.form
            .ref(form)
            .attrs({ novalidate: "", method: "post" })
            .class("space-y-4 px-5 py-4")
            .on("submit", ({ fields }) =>
              Message.Submitted({
                current: Redacted.make(fields.current ?? ""),
                next: Redacted.make(fields.new ?? ""),
                confirm: Redacted.make(fields.confirm ?? ""),
              }),
            )
            .children(
              h.input.attrs({
                hidden: "",
                readonly: "",
                name: "username",
                autocomplete: "username",
                value: h.props.email,
              }),
              ...passwordFields.map(([name, label, autocomplete]) =>
                h.div.class("flex flex-wrap items-center justify-between gap-x-6 gap-y-2").children(
                  h.label
                    .attr("for", "password-" + name)
                    .class("text-sm font-medium")
                    .children(label),
                  h.input
                    .ref(refs[name])
                    .attrs({
                      id: "password-" + name,
                      name,
                      type: "password",
                      autocomplete,
                      "aria-invalid": model.invalid === name ? "true" : "false",
                      "aria-describedby": model.invalid === name ? "password-result" : undefined,
                    })
                    .class(
                      "min-h-9 w-64 max-w-full rounded-md border border-line bg-canvas px-2.5 text-sm aria-invalid:border-danger",
                    ),
                ),
              ),
              h.div.class("flex flex-wrap items-center justify-between gap-3").children(
                h.p
                  .attrs({ role: "status", id: "password-result" })
                  .class("text-sm empty:hidden")
                  .children(
                    model.result !== "" &&
                      h.span
                        .class(model.invalid === null ? "text-clean" : "text-danger")
                        .children(model.result),
                  ),
                model.result === "" &&
                  h.p
                    .class("text-sm text-ink-muted")
                    .children("This signs you out everywhere else."),
                Button(h, {
                  tone: "primary",
                  type: "submit",
                  disabled: model.pending,
                  className: "ms-auto",
                }).children("Change password"),
              ),
            ),
        ],
      }),
  })
  .pipe(Component.provide(ChangePassword.layer));
