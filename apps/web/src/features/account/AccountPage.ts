import { Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component } from "effect/ui";
import { Html, HtmlSubscription } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { CurrentSession, SessionService } from "#/rpc/SessionService.ts";
import { SidebarPage } from "#/ui/SidebarLayout.ts";

import { PreferenceSettings } from "../preferences/PreferenceSettings.ts";
import { ConnectedDevices } from "./ConnectedDevices.ts";
import { LinkedAccounts } from "./LinkedAccounts.ts";
import { PasswordSection } from "./PasswordSection.ts";
import { ProfileSection } from "./ProfileSection.ts";
import { signInFailureMessage } from "./signInFailures.ts";

class RefreshSession extends Command.Service<RefreshSession>()("web/RefreshSession", {
  args: {},
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      SessionService,
      ({ refresh }) =>
        () =>
          refresh(),
    ),
  );
}

export const AccountPage = Html.component({
  name: "AccountPage",
  props: Schema.Struct({ route: AppRoute.subset(["Account"]) }),
  model: Schema.Null,
  message: Schema.Literal("Shown"),
  queries: { session: { query: CurrentSession, args: () => ({}) } },
})
  .make({
    init: () => null,
    subscriptions: () => [
      HtmlSubscription.onVisibility((visible) => (visible ? ("Shown" as const) : undefined)),
    ],
    update: ($) => $.run(RefreshSession.make({}).pipe(Command.asNoop)),
    view: (h) => {
      const session = h.queries.session;

      if (!AsyncResult.isSuccess(session)) {
        return h.div();
      }

      const signedIn = session.value._tag === "SignedIn" ? session.value : null;
      const failure = signInFailureMessage(h.props.route.search.failure);

      return SidebarPage(h, {
        title: signedIn === null ? "Appearance" : "Profile",
        content: [
          h.div.class("space-y-8").children(
            failure !== null &&
              h.p
                .attr("role", "alert")
                .class(
                  "rounded-xl border border-danger/30 bg-danger-soft px-5 py-4 max-xs:px-3 text-sm text-danger",
                )
                .children("Linking didn't work. ", failure),
            signedIn &&
              ProfileSection(h, { key: signedIn.user.id, props: { user: signedIn.user } }),
            signedIn &&
              signedIn.methods.passwords &&
              signedIn.user.hasPassword &&
              PasswordSection(h, { key: signedIn.user.id, props: { email: signedIn.user.email } }),
            signedIn &&
              (signedIn.methods.provider ?? signedIn.methods.tailscale) !== null &&
              LinkedAccounts(h, {
                key: signedIn.user.id,
                props: {
                  user: signedIn.user,
                  passwords: signedIn.methods.passwords,
                  provider: signedIn.methods.provider?.name ?? null,
                  tailscale: signedIn.methods.tailscale && {
                    login: signedIn.tailscaleLogin ?? null,
                    isOwn: signedIn.ownsTailscaleLogin ?? false,
                  },
                },
              }),
            signedIn &&
              ConnectedDevices(h, { key: signedIn.user.id, props: { owner: signedIn.user.id } }),
            PreferenceSettings(h, {
              key: "preferences",
              props: {
                title:
                  session.value._tag === "Open" ? "Shared while sign-in is off" : "Preferences",
                hasLibrary: signedIn !== null,
              },
            }),
          ),
        ],
      });
    },
  })
  .pipe(Component.provide(RefreshSession.layer));
