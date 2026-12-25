import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { CurrentSession } from "#/rpc/SessionService.ts";
import { SidebarPage } from "#/ui/SidebarLayout.ts";

import { PreferenceSettings } from "../preferences/PreferenceSettings.ts";
import { PasswordSection } from "./PasswordSection.ts";
import { ProfileSection } from "./ProfileSection.ts";

export const AccountPage = Html.component({
  name: "AccountPage",
  props: Schema.Struct({ route: AppRoute.subset(["Account"]) }),
  model: Schema.Null,
  message: Schema.Never,
  queries: { session: { query: CurrentSession, args: () => ({}) } },
}).make({
  init: () => null,
  update: () => null,
  view: (h) => {
    const session = h.queries.session;

    if (!AsyncResult.isSuccess(session)) {
      return h.div();
    }

    const signedIn = session.value._tag === "SignedIn" ? session.value : null;

    return SidebarPage(h, {
      title: signedIn === null ? "Appearance" : "Profile",
      content: [
        h.div.class("space-y-8").children(
          signedIn && ProfileSection(h, { key: signedIn.user.id, props: { user: signedIn.user } }),
          signedIn &&
            signedIn.methods.passwords &&
            signedIn.user.hasPassword &&
            PasswordSection(h, { key: signedIn.user.id, props: { email: signedIn.user.email } }),
          PreferenceSettings(h, {
            key: "preferences",
            props: {
              title:
                session.value._tag === "Open"
                  ? "For everyone, while sign-in is off"
                  : "Preferences",
              hasLibrary: signedIn !== null,
            },
          }),
        ),
      ],
    });
  },
});
