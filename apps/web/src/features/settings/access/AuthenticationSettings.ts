import { Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { signInFailureMessage } from "#/features/account/signInFailures.ts";
import { fleetQuery } from "#/rpc/fleetQuery.ts";
import { Hub } from "#/rpc/Hub.ts";
import { CurrentSession } from "#/rpc/SessionService.ts";
import { save, SaveState, SaveStatus } from "#/ui/SaveState.ts";
import { SettingsRow, SettingsSection } from "#/ui/SettingsSection.ts";
import { SidebarPage } from "#/ui/SidebarLayout.ts";
import { Switch } from "#/ui/TextField.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";

import { LiveAuth } from "./liveAccess.ts";
import { Method, MethodDialog } from "./MethodDialog.ts";
import { UserDialog } from "./UserDialog.ts";

import type { AuthSettingsView } from "@fleetfrog/protocol/domain/user";

const Message = UiSchema.TaggedEnum({
  RequestedSetup: {},
  RequestedChange: { method: Method },
  ClosedDialog: {},
  ChangedProvider: { wanted: Schema.Boolean },
  ChangedGravatar: { enabled: Schema.Boolean },
  GravatarFinished: { state: SaveState },
});

class SaveGravatar extends Command.Service<SaveGravatar>()("web/SaveGravatar", {
  args: { enabled: Schema.Boolean },
  success: SaveState,
}) {
  static readonly layer = this.toLayer(
    Effect.map(Hub, (hub) => (input) => save(hub.write((client) => client.SetGravatar(input)))),
  );
}

function describeProvider({ oidc, provider }: AuthSettingsView) {
  if (oidc === null) {
    return "Set up a sign-in provider such as Authentik.";
  }

  return provider
    ? `People sign in through ${oidc.providerName}.`
    : `Turn on to let people sign in through ${oidc.providerName}.`;
}

export const AuthenticationSettings = Html.component({
  name: "AuthenticationSettings",
  props: Schema.Struct({ route: AppRoute.subset(["Authentication"]) }),
  model: Schema.Struct({
    asking: Schema.NullOr(Schema.Union([Method, Schema.Literal("Setup")])),
    wanted: Schema.Boolean,
    gravatar: SaveState,
  }),
  message: Message,
  queries: {
    fleet: fleetQuery,
    auth: { query: LiveAuth, args: () => ({}) },
    session: { query: CurrentSession, args: () => ({}) },
  },
})
  .make({
    init: () => ({
      asking: null,
      wanted: false,
      gravatar: SaveState.Idle(),
    }),
    update: {
      RequestedSetup: ($) => $.evolve({ asking: "Setup" }),
      RequestedChange: ($, { method }) => $.evolve({ asking: method }),
      ClosedDialog: ($) => $.evolve({ asking: null }),
      ChangedProvider: ($, { wanted }) => $.evolve({ wanted }),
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
          content: [waitingForHub(h, h.queries.fleet, "settings")],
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
      const { passwords, provider, tailscale, oidc } = settings;

      const signedIn =
        AsyncResult.isSuccess(session) && session.value._tag === "SignedIn" ? session.value : null;

      const failure = signInFailureMessage(h.props.route.search.failure);
      const only = [passwords, provider, tailscale].filter(Boolean).length === 1;
      const keptOn = "The only way to sign in, so it stays on until you turn on another.";
      const ask = (method: typeof Method.Type) => Message.RequestedChange({ method });
      const wanted = model.wanted && oidc === null;

      const toggleProvider = (on: boolean) => {
        if (oidc === null && !provider) {
          return Message.ChangedProvider({ wanted: on });
        }

        return ask(on ? "ActivateProvider" : "DisableProvider");
      };

      return SidebarPage(h, {
        title,
        content: [
          failure !== null &&
            h.p
              .attr("role", "alert")
              .class(
                "rounded-xl border border-danger/30 bg-danger-soft px-5 py-4 text-sm text-danger",
              )
              .children("OpenID Connect is still off. ", failure),
          SettingsSection(h, {
            title: "Sign-in methods",
            children: [
              SettingsRow(h, {
                title: "Email and password",
                description: only && passwords ? keptOn : "Manage accounts under Users.",
                htmlFor: "passwords",
                control: Switch(h, {
                  id: "passwords",
                  label: "Email and password",
                  descriptionId: "passwords-description",
                  checked: passwords,
                  disabled: only && passwords,
                  onToggle: (on) => (on ? Message.RequestedSetup() : ask("DisablePasswords")),
                }),
              }),
              SettingsRow(h, {
                title: "OpenID Connect",
                description: only && provider ? keptOn : describeProvider(settings),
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
                    disabled: only && provider,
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
                  description: !settings.tailscaleAvailable
                    ? "Tailscale sign-in is unavailable. Check FLEETFROG_DASHBOARD_SOCKET on the hub."
                    : only && tailscale
                      ? keptOn
                      : "Open the dashboard at its Tailscale address to sign in with Tailscale.",
                  htmlFor: "tailscale",
                  control: Switch(h, {
                    id: "tailscale",
                    label: "Tailscale",
                    descriptionId: "tailscale-description",
                    checked: tailscale,
                    disabled: only && tailscale,
                    onToggle: (on) => ask(on ? "EnableTailscale" : "DisableTailscale"),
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
                  "For users without a picture, each viewer's browser sends Gravatar a hash of the user's email address.",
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
            ? signedIn !== null &&
              UserDialog(h, {
                key: "setup",
                props: { action: { _tag: "Setup", user: signedIn.user } },
                onEmit: { Closed: () => Message.ClosedDialog() },
              })
            : model.asking !== null &&
              MethodDialog(h, {
                key: "method",
                props: {
                  method: model.asking,
                  settings,
                  tailscaleLogin: signedIn?.tailscaleLogin ?? null,
                },
                onEmit: { Closed: () => Message.ClosedDialog() },
              }),
        ],
      });
    },
  })
  .pipe(Component.provide([LiveAuth.layer, SaveGravatar.layer]));
