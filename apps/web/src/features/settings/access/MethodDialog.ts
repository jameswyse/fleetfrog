import { Effect, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { sessionFailure } from "#/features/account/signInFailures.ts";
import { SessionService } from "#/rpc/SessionService.ts";
import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { AuthSettingsView, isSignInOn } from "@fleetfrog/protocol/domain/user";

const DirectMethod = Schema.Literals([
  "TurnOff",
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

function confirmation(method: Method, settings: AuthSettingsView, pending: boolean) {
  const providerName = settings.oidc?.providerName ?? "the provider";

  if (method === "ActivateProvider") {
    return {
      title: `Sign in with ${providerName}?`,
      label: `Sign in with ${providerName}`,
      body: isSignInOn(settings)
        ? `Sign in with your admin account through ${providerName} to turn on OpenID Connect. If you haven't linked an account yet, use the same email address.`
        : `Sign-in is off, so OpenID Connect turns on once you've signed in through ${providerName}, which checks it works. Then everyone has to sign in, and you stay an admin.`,
    };
  }

  if (method === "EnableTailscale") {
    return {
      title: "Turn on Tailscale sign-in?",
      label: pending ? "Turning on…" : "Turn on",
      body:
        "People on your tailnet sign in as their Tailscale account, which becomes a FleetFrog user the first time. Your Tailscale account becomes an admin, and you're signed in with it." +
        (isSignInOn(settings) ? "" : " Everyone else has to sign in."),
    };
  }

  if (method === "TurnOff") {
    return {
      title: "Turn off sign-in?",
      label: pending ? "Turning off…" : "Turn off sign-in",
      body: "Anyone who can reach the dashboard will be able to use all of it, including Cleanup and Settings. Do this only on a private network, or behind a proxy that signs people in.",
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
  props: Schema.Struct({ method: Method, settings: AuthSettingsView }),
  model: Schema.Struct({ pending: Schema.Boolean, failure: Schema.String }),
  message: Message,
  events: Events,
  restore: false,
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
      const { method, settings } = h.props;
      const { title, label, body } = confirmation(method, settings, pending);
      const activate = method === "ActivateProvider";
      const buttons = "flex justify-end gap-3";

      return Dialog(h, {
        key: "method",
        title,
        open: true,
        onClose: Message.Closed(),
        dismissible: !pending,
        content: [
          h.div.class("space-y-4 text-sm").children(
            h.p(body),
            method === "TurnOff" &&
              h.p
                .class("text-ink-muted")
                .children("Accounts stay, ready for when you turn sign-in back on."),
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
