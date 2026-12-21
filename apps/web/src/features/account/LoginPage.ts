import { Effect, Redacted, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { LogIn } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { SessionService } from "#/rpc/SessionService.ts";
import { Button, Spinner } from "#/ui/Button.ts";
import { Icon } from "#/ui/Icon.ts";
import { FrogMark, TailscaleMark } from "#/ui/Logo.ts";
import { SignInMethods, localPath } from "@fleetfrog/protocol/dashboard/auth";

import { signInFailureMessage } from "./signInFailures.ts";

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
              onFailure: (error) =>
                input === null
                  ? Message.RejectedTailscale({ error })
                  : Message.RejectedPassword({ error }),
            }),
          ),
    ),
  );
}
const emailRef = Html.ref("Email", "input");

const inputClass =
  "min-h-10 w-full rounded-lg border border-line bg-canvas px-3 text-base sm:text-sm aria-invalid:border-danger";

const providerClass =
  "inline-flex min-h-11 w-full items-center justify-center gap-2.5 rounded-lg border border-line bg-surface px-3 text-sm font-medium text-ink shadow-[0_1px_2px_oklch(0_0_0/0.05)] hover:bg-surface-raised";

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
  props: Schema.Struct({ methods: SignInMethods, route: AppRoute.subset(["Login"]) }),
  model: Model,
  message: Message,
  restore: false,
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
      const { route, methods } = h.props;
      const { provider, passwords, tailscale } = methods;
      const identity = tailscale?.identity;
      const failure = signInFailureMessage(route.search.failure);
      const redirect = localPath(route.search.redirect);
      const line = h.span.attr("aria-hidden", "true").class("h-px flex-1 bg-line");

      return h.main
        .class(
          "relative isolate flex min-h-dvh flex-col items-center justify-center overflow-hidden px-4 py-16",
        )
        .children(
          h.div
            .attr("aria-hidden", "true")
            .class(
              "pointer-events-none absolute inset-0 -z-10 bg-[radial-gradient(48rem_32rem_at_50%_18%,color-mix(in_oklab,var(--logo-frog)_16%,transparent),transparent_70%)]",
            ),
          h.div.class("w-full max-w-sm").children(
            FrogMark(
              h,
              "rise-in mx-auto h-auto w-40 drop-shadow-[0_12px_24px_color-mix(in_oklab,var(--logo-frog)_35%,transparent)]",
            ),
            h.h1
              .class(
                "rise-in mt-8 text-center text-2xl font-semibold tracking-tight text-balance [animation-delay:100ms]",
              )
              .children("Sign in to FleetFrog"),
            h.div.class("mt-8").children(
              h.div
                .class(
                  "rise-in space-y-5 rounded-2xl bg-surface p-6 shadow-[0_0_0_1px_var(--line),0_1px_2px_oklch(0_0_0/0.04),0_12px_32px_-8px_oklch(0_0_0/0.12)] [animation-delay:200ms] sm:p-8",
                )
                .children(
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
                      .attr(
                        "href",
                        "/auth/oidc/start?" + new URLSearchParams({ redirect }).toString(),
                      )
                      .class(providerClass)
                      .children(
                        provider.icon === null
                          ? Icon(h, LogIn, "text-ink-muted")
                          : h.img
                              .attrs({ src: "/auth/provider-icon/" + provider.icon, alt: "" })
                              .class("size-5 object-contain"),
                        "Sign in with " + provider.name,
                      ),
                  (identity || provider) &&
                    passwords &&
                    h.p
                      .class("flex items-center gap-3 text-xs text-ink-muted")
                      .children(line, "or", line),
                  passwords && passwordForm(h, model),
                  tailscale &&
                    identity === null &&
                    h.p
                      .class("text-sm text-ink-muted")
                      .children(
                        "To sign in with Tailscale, open the dashboard at its Tailscale address on a device signed in to Tailscale.",
                      ),
                ),
            ),
          ),
        );
    },
  })
  .pipe(Component.provide(Login.layer));
