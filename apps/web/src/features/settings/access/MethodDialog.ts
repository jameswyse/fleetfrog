import { Effect, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { sessionFailure } from "#/features/account/signInFailures.ts";
import { SessionService } from "#/rpc/SessionService.ts";
import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { AuthSettingsView } from "@fleetfrog/protocol/domain/user";

const DirectMethod = Schema.Literals([
  "DisablePasswords",
  "DisableProvider",
  "DisableTailscale",
  "EnableTailscale",
]);

export const Method = Schema.Union([DirectMethod, Schema.Literal("ActivateProvider")]);
type Method = typeof Method.Type;

const Message = UiSchema.TaggedEnum({
  Confirmed: {},
  Failed: { message: Schema.String },
  Closed: {},
});

const Events = UiSchema.TaggedEnum({ Closed: {} });
class ChangeMethod extends Command.Service<ChangeMethod>()("web/ChangeMethod", {
  args: {
    method: DirectMethod,
  },
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      SessionService,
      (session) =>
        ({ method }) =>
          session.changeMethods({ _tag: method }).pipe(
            Effect.match({
              onSuccess: () => Message.Closed(),
              onFailure: (error) =>
                Message.Failed({ message: sessionFailure(error, "changeMethods") }),
            }),
          ),
    ),
  );
}

const Props = Schema.Struct({
  method: Method,
  settings: AuthSettingsView,
  tailscaleLogin: Schema.NullOr(Schema.String),
});

function confirmation({ method, settings, tailscaleLogin }: typeof Props.Type, pending: boolean) {
  const providerName = settings.oidc?.providerName ?? "the provider";

  if (method === "ActivateProvider") {
    return {
      title: `Sign in with ${providerName}?`,
      label: `Sign in with ${providerName}`,
      body: `Sign in with your admin account through ${providerName} to turn on OpenID Connect. If you haven't linked an account yet, use the same email address.`,
    };
  }

  if (method === "EnableTailscale") {
    return {
      title: "Turn on Tailscale sign-in?",
      label: pending ? "Turning on…" : "Turn on",
      body:
        "People on your tailnet can sign in with their Tailscale account. New people become FleetFrog users the first time." +
        (tailscaleLogin === null
          ? ""
          : ` The Tailscale login ${tailscaleLogin} will be linked to your FleetFrog account, so check that it's yours.`),
    };
  }

  const name = {
    DisablePasswords: "passwords",
    DisableProvider: "OpenID Connect",
    DisableTailscale: "Tailscale sign-in",
  }[method];

  const remaining = [
    settings.passwords && method !== "DisablePasswords" && "with a password",
    settings.provider && method !== "DisableProvider" && "through " + providerName,
    settings.tailscale && method !== "DisableTailscale" && "through Tailscale",
  ]
    .filter(Boolean)
    .join(" or ");

  return {
    title: `Turn off ${name}?`,
    label: "Turn off " + name,
    body:
      `People can sign in only ${remaining}.` +
      (method === "DisablePasswords"
        ? " Passwords stay, ready for when you turn them back on."
        : "") +
      " Everyone else is signed out.",
  };
}

export const MethodDialog = Html.component({
  name: "MethodDialog",
  props: Props,
  model: Schema.Struct({ pending: Schema.Boolean, failure: Schema.String }),
  message: Message,
  events: Events,
})
  .make({
    init: () => ({ pending: false, failure: "" }),
    update: {
      Closed: ($) => $.emit(Events.Closed()),
      Failed: ($, { message }) => $.evolve({ failure: message, pending: false }),
      Confirmed: ($) =>
        $.model.pending || $.props.method === "ActivateProvider"
          ? $.model
          : $.evolve({ pending: true, failure: "" }).run(
              ChangeMethod.make({ method: $.props.method }),
            ),
    },
    view: (h, { pending, failure }) => {
      const { method } = h.props;
      const { title, label, body } = confirmation(h.props, pending);
      const activate = method === "ActivateProvider";
      const buttons = "flex flex-wrap justify-end gap-3";

      return Dialog(h, {
        key: "method",
        title,
        open: true,
        onClose: Message.Closed(),
        dismissible: !pending,
        content: [
          h.div.class("space-y-4 text-sm").children(
            h.p(body),
            h.p.attr("role", "status").class("text-danger empty:hidden").children(failure),
            (activate
              ? h.form.attrs({ method: "post", action: "/auth/oidc/activate", rel: "external" })
              : h.div
            )
              .class(buttons)
              .children(
                Button(h, { onPress: Message.Closed(), disabled: pending }).children("Cancel"),
                activate
                  ? Button(h, { tone: "primary", type: "submit" }).children(label)
                  : Button(h, {
                      onPress: Message.Confirmed(),
                      tone: method === "EnableTailscale" ? "primary" : "danger",
                      disabled: pending,
                    }).children(label),
              ),
          ),
        ],
      });
    },
  })
  .pipe(Component.provide(ChangeMethod.layer));
