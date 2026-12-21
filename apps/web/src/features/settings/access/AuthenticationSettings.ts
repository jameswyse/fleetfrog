import { Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { sessionFailure, signInFailureMessage } from "#/features/account/signInFailures.ts";
import { Hub } from "#/rpc/Hub.ts";
import { CurrentSession, SessionService } from "#/rpc/SessionService.ts";
import { SidebarPage } from "#/ui/SidebarLayout.ts";
import { Switch } from "#/ui/TextField.ts";
import { isSignInOn } from "@fleetfrog/protocol/domain/user";

import { save, SaveState, SaveStatus } from "../SaveState.ts";
import { SettingsRow, SettingsSection } from "../SettingsSection.ts";
import { LiveAuth } from "./liveAccess.ts";
import { Method, MethodDialog } from "./MethodDialog.ts";
import { UserDialog } from "./UserDialogs.ts";

const Message = UiSchema.TaggedEnum({
  RequestedSetup: {},
  RequestedChange: { method: Method },
  ClosedDialog: {},
  ChangedProvider: { wanted: Schema.Boolean },
  RequestedProvider: {},
  ProviderFinished: { state: SaveState },
  ChangedGravatar: { enabled: Schema.Boolean },
  GravatarFinished: { state: SaveState },
});

class EnableProvider extends Command.Service<EnableProvider>()("web/EnableProvider", {
  args: {},
  success: SaveState,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      SessionService,
      (session) => () =>
        session.changeMethods({ _tag: "EnableProvider" }).pipe(
          Effect.match({
            onFailure: (error) =>
              SaveState.Failed({ message: sessionFailure(error, "changeMethods") }),
            onSuccess: () => SaveState.Saved(),
          }),
        ),
    ),
  );
}
class SaveGravatar extends Command.Service<SaveGravatar>()("web/SaveGravatar", {
  args: { enabled: Schema.Boolean },
  success: SaveState,
}) {
  static readonly layer = this.toLayer(
    Effect.map(Hub, (hub) => (input) => save(hub.write((client) => client.SetGravatar(input)))),
  );
}

export const AuthenticationSettings = Html.component({
  name: "AuthenticationSettings",
  props: Schema.Struct({ route: AppRoute.subset(["Authentication"]) }),
  model: Schema.Struct({
    asking: Schema.NullOr(Schema.Union([Method, Schema.Literal("Setup")])),
    wanted: Schema.Boolean,
    provider: SaveState,
    gravatar: SaveState,
  }),
  message: Message,
  restore: false,
  queries: {
    auth: { query: LiveAuth, args: () => ({}) },
    session: { query: CurrentSession, args: () => ({}) },
  },
})
  .make({
    init: () => ({
      asking: null,
      wanted: false,
      provider: SaveState.Idle(),
      gravatar: SaveState.Idle(),
    }),
    update: {
      RequestedSetup: ($) => $.evolve({ asking: "Setup" }),
      RequestedChange: ($, { method }) => $.evolve({ asking: method }),
      ClosedDialog: ($) => $.evolve({ asking: null }),
      ChangedProvider: ($, { wanted }) => $.evolve({ wanted }),
      RequestedProvider: ($) =>
        $.evolve({ provider: SaveState.Saving() }).run(
          Command.map(EnableProvider.make({}), (state) => Message.ProviderFinished({ state })),
        ),
      ProviderFinished: ($, { state }) => $.evolve({ provider: state }),
      ChangedGravatar: ($, { enabled }) =>
        $.evolve({ gravatar: SaveState.Saving() }).run(
          Command.map(SaveGravatar.make({ enabled }), (state) =>
            Message.GravatarFinished({ state }),
          ),
        ),
      GravatarFinished: ($, { state }) => $.evolve({ gravatar: state }),
    },
    view: (h, model) => {
      const title = "Authentication";
      const { auth, session } = h.queries;

      if (!AsyncResult.isSuccess(auth)) {
        return SidebarPage(h, {
          title,
          content: [
            h.p.class("py-16 text-center text-sm text-ink-muted").children("Waiting for the hub…"),
          ],
        });
      }

      if (auth.value._tag === "Failed") {
        return SidebarPage(h, {
          title,
          content: [
            h.p
              .attr("role", "alert")
              .class("py-16 text-center text-sm text-danger")
              .children(auth.value.message),
          ],
        });
      }

      const settings = auth.value.value;
      const { passwords, provider, tailscale, oidc, overridden } = settings;

      const user =
        AsyncResult.isSuccess(session) && session.value._tag === "SignedIn"
          ? session.value.user
          : null;

      const failure = signInFailureMessage(h.props.route.search.failure);
      const signInOn = isSignInOn(settings);
      const ask = (method: typeof Method.Type) => Message.RequestedChange({ method });
      const wanted = model.wanted && oidc === null;

      const toggleProvider = (on: boolean) => {
        if (oidc === null && !provider) {
          return Message.ChangedProvider({ wanted: on });
        }

        if (!on) {
          return ask(passwords || tailscale ? "DisableProvider" : "TurnOff");
        }

        return signInOn ? Message.RequestedProvider() : ask("ActivateProvider");
      };

      return SidebarPage(h, {
        title,
        content: [
          overridden &&
            h.p
              .class(
                "rounded-xl border border-changes/30 bg-changes-soft px-5 py-4 text-sm text-changes",
              )
              .children(
                "FLEETFROG_AUTH_MODE=none on the hub keeps sign-in off. Remove it and restart the hub to choose here.",
              ),
          failure !== null &&
            h.p
              .attr("role", "alert")
              .class(
                "rounded-xl border border-danger/30 bg-danger-soft px-5 py-4 text-sm text-danger",
              )
              .children("OpenID Connect is still off. ", failure),
          SettingsSection(h, {
            title: "Sign-in methods",
            status: SaveStatus(h, { state: model.provider }),
            children: [
              SettingsRow(h, {
                title: "Email and password",
                description: "People sign in with an account under Users.",
                htmlFor: "passwords",
                control: Switch(h, {
                  id: "passwords",
                  label: "Email and password",
                  descriptionId: "passwords-description",
                  checked: passwords,
                  disabled: overridden,
                  onToggle: (on) =>
                    on
                      ? Message.RequestedSetup()
                      : ask(provider || tailscale ? "DisablePasswords" : "TurnOff"),
                }),
              }),
              SettingsRow(h, {
                title: "OpenID Connect",
                description:
                  oidc === null
                    ? "People sign in through a provider such as Authentik."
                    : `People sign in through ${oidc.providerName}.`,
                htmlFor: "provider",
                control: h.div.class("flex items-center gap-4").children(
                  oidc !== null &&
                    h.a
                      .attr("href", AppRoute.Oidc.href())
                      .class("text-sm text-accent-text underline-offset-2 hover:underline")
                      .children("Settings"),
                  Switch(h, {
                    id: "provider",
                    label: "OpenID Connect",
                    descriptionId: "provider-description",
                    checked: provider || wanted,
                    disabled: overridden,
                    readOnly: model.provider._tag === "Saving",
                    onToggle: toggleProvider,
                  }),
                ),
                children: [
                  wanted &&
                    h.div
                      .class(
                        "flex flex-wrap items-center justify-between gap-3 rounded-lg border border-changes/30 bg-changes-soft px-4 py-3 text-sm text-changes",
                      )
                      .children(
                        h.p("OpenID Connect needs setting up before it can turn on."),
                        h.a
                          .attr("href", AppRoute.Oidc.href({ search: { enable: true } }))
                          .class(
                            "inline-flex min-h-8 items-center rounded-md bg-accent px-3 font-medium text-accent-ink hover:bg-accent-hover",
                          )
                          .children("Set up"),
                      ),
                ],
              }),
              (settings.tailscaleAvailable || tailscale) &&
                SettingsRow(h, {
                  title: "Tailscale",
                  description: settings.tailscaleAvailable
                    ? "People on your tailnet sign in as their Tailscale account, when they open the dashboard at its Tailscale address."
                    : "Tailscale Serve no longer fronts the hub, so nobody can sign in this way.",
                  htmlFor: "tailscale",
                  control: Switch(h, {
                    id: "tailscale",
                    label: "Tailscale",
                    descriptionId: "tailscale-description",
                    checked: tailscale,
                    disabled: overridden,
                    onToggle: (on) =>
                      ask(
                        on
                          ? "EnableTailscale"
                          : passwords || provider
                            ? "DisableTailscale"
                            : "TurnOff",
                      ),
                  }),
                }),
            ],
          }),
          SettingsSection(h, {
            title: "Pictures",
            status: SaveStatus(h, { state: model.gravatar }),
            children: [
              SettingsRow(h, {
                title: "Gravatar",
                description:
                  "Users without a picture get their Gravatar. Each viewer's browser sends Gravatar a hash of the user's email to fetch it.",
                htmlFor: "gravatar",
                control: Switch(h, {
                  id: "gravatar",
                  label: "Gravatar",
                  descriptionId: "gravatar-description",
                  checked: settings.gravatar,
                  readOnly: model.gravatar._tag === "Saving",
                  onToggle: (enabled) => Message.ChangedGravatar({ enabled }),
                }),
              }),
            ],
          }),
          model.asking === "Setup"
            ? UserDialog(h, {
                key: "setup",
                props: { action: { _tag: "Setup", user, signInOn } },
                onEmit: { Closed: () => Message.ClosedDialog() },
              })
            : model.asking !== null &&
              MethodDialog(h, {
                key: "method",
                props: { method: model.asking, settings },
                onEmit: { Closed: () => Message.ClosedDialog() },
              }),
        ],
      });
    },
  })
  .pipe(Component.provide([LiveAuth.layer, EnableProvider.layer, SaveGravatar.layer]));
