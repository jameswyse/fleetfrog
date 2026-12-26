import { Effect, Redacted, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { SessionService, type SessionError } from "#/rpc/SessionService.ts";
import { Button, Spinner } from "#/ui/Button.ts";
import { TailscaleMark } from "#/ui/Logo.ts";
import { SignInMethods, localPath } from "@fleetfrog/protocol/dashboard/auth";

import { providerClass, ProviderButtonContent } from "./ProviderButton.ts";
import { SignedOutPage } from "./SignedOutPage.ts";
import { sessionFailure, signInFailureMessage } from "./signInFailures.ts";

const secret = Schema.Redacted(Schema.String);
const credentials = { email: Schema.String, password: secret };

const Message = UiSchema.TaggedEnum({
  SubmittedPassword: credentials,
  RequestedTailscale: {},
  RejectedPassword: { error: Schema.String },
  RejectedTailscale: { error: Schema.String },
  SignedIn: {},
});

class Login extends Command.Service<Login>()("web/Login", {
  args: { credentials: Schema.NullOr(Schema.Struct(credentials)) },
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      SessionService,
      (s) =>
        ({ credentials: input }) =>
          (input === null ? s.signInWithTailscale : s.signIn(input.email, input.password)).pipe(
            Effect.match({
              onSuccess: () => Message.SignedIn(),
              onFailure: (failure: SessionError) => {
                const error = sessionFailure(failure, "login");

                return input === null
                  ? Message.RejectedTailscale({ error })
                  : Message.RejectedPassword({ error });
              },
            }),
          ),
    ),
  );
}
const emailRef = Html.ref("Email", "input");

const inputClass =
  "min-h-10 w-full rounded-lg border border-line bg-canvas px-3 text-sm aria-invalid:border-danger";

const Model = Schema.Struct({
  error: Schema.String,
  tailscaleError: Schema.String,
  pending: Schema.NullOr(Schema.Literals(["password", "tailscale"])),
});

function passwordForm(h: Html.H<typeof Message.Type>, model: typeof Model.Type) {
  const attributes = {
    "aria-invalid": model.error !== "" ? "true" : "false",
    "aria-describedby": "login-error",
    required: "",
  } as const;

  return h.form
    .attrs({ novalidate: "", method: "post" })
    .class("space-y-4")
    .on("submit", ({ fields }) =>
      Message.SubmittedPassword({
        email: fields.email ?? "",
        password: Redacted.make(fields.password ?? ""),
      }),
    )
    .children(
      h.div.class("space-y-1.5").children(
        h.label.attr("for", "email").class("block text-sm font-medium").children("Email"),
        h.input
          .ref(emailRef)
          .attrs({
            ...attributes,
            id: "email",
            "data-personal": "",
            name: "email",
            type: "email",
            autocomplete: "username",
            inputmode: "email",
          })
          .class(inputClass),
      ),
      h.div.class("space-y-1.5").children(
        h.label.attr("for", "password").class("block text-sm font-medium").children("Password"),
        h.input
          .attrs({
            ...attributes,
            id: "password",
            name: "password",
            type: "password",
            autocomplete: "current-password",
          })
          .class(inputClass),
      ),
      h.p
        .attrs({ id: "login-error", role: "alert" })
        .class("text-sm text-danger empty:hidden")
        .children(model.error),
      Button(h, {
        type: "submit",
        tone: "primary",
        disabled: model.pending !== null,
        className: "min-h-10 w-full",
      }).children(model.pending === "password" && Spinner(h), "Sign in"),
    );
}

export const LoginPage = Html.component({
  name: "LoginPage",
  props: Schema.Struct({
    methods: SignInMethods,
    route: AppRoute.subset(["Login"]),
    sessionEnded: Schema.Boolean,
  }),
  model: Model,
  message: Message,
})
  .make({
    init: () => ({
      error: "",
      tailscaleError: "",
      pending: null,
    }),
    update: {
      SubmittedPassword: ($, { email, password }) =>
        $.model.pending !== null
          ? $.model
          : $.evolve({ pending: "password", error: "" }).run(
              Login.make({ credentials: { email, password } }),
            ),
      RequestedTailscale: ($) =>
        $.model.pending !== null
          ? $.model
          : $.evolve({ pending: "tailscale", tailscaleError: "" }).run(
              Login.make({ credentials: null }),
            ),
      RejectedPassword: ($, { error }) =>
        $.evolve({ pending: null, error }).run(HtmlCommand.focus(emailRef, () => Component.noop)),
      RejectedTailscale: ($, { error }) => $.evolve({ pending: null, tailscaleError: error }),
      SignedIn: ($) => $.model,
    },
    view: (h, model) => {
      const { route, methods, sessionEnded } = h.props;
      const { provider, passwords, tailscale } = methods;
      const identity = tailscale?.identity;
      const failure = signInFailureMessage(route.search.failure);
      const redirect = localPath(route.search.redirect);
      const line = h.span.attr("aria-hidden", "true").class("h-px flex-1 bg-line");

      return SignedOutPage(h, {
        title: "Sign in to FleetFrog",
        children: [
          sessionEnded &&
            h.p
              .attr("role", "alert")
              .class("text-sm")
              .children(
                "Your session ended, so sign in again. If you were saving a change, check that it was saved.",
              ),
          failure !== null &&
            h.p.attr("role", "alert").class("text-sm text-danger").children(failure),
          identity &&
            h.div.class("space-y-2").children(
              h.button
                .attrs({ type: "button", "aria-describedby": "tailscale-error" })
                .disabled(model.pending !== null)
                .class(providerClass)
                .on("click", Message.RequestedTailscale())
                .children(
                  model.pending === "tailscale" ? Spinner(h) : TailscaleMark(h),
                  "Continue as " + identity.name,
                ),
              h.p
                .class("text-center text-xs text-ink-muted")
                .children(
                  "Signed in to Tailscale as ",
                  h.span.attr("data-personal", "").children(identity.login),
                ),
              h.p
                .attrs({ role: "alert", id: "tailscale-error" })
                .class("text-sm text-danger empty:hidden")
                .children(model.tailscaleError),
            ),
          provider &&
            h.a
              .attr("rel", "external")
              .attr("href", "/auth/oidc/start?" + new URLSearchParams({ redirect }).toString())
              .class(providerClass)
              .children(ProviderButtonContent(h, provider)),
          (identity || provider) &&
            passwords &&
            h.p.class("flex items-center gap-3 text-xs text-ink-muted").children(line, "or", line),
          passwords && passwordForm(h, model),
          tailscale &&
            identity === null &&
            h.p
              .class("text-sm text-ink-muted")
              .children(
                "On a device signed in to Tailscale, open the dashboard at its Tailscale address.",
              ),
        ],
      });
    },
  })
  .pipe(Component.provide(Login.layer));
