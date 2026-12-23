import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { fleetQuery } from "#/rpc/fleetQuery.ts";
import { SidebarPage } from "#/ui/SidebarLayout.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";

import { LiveAuth } from "./liveAccess.ts";
import { ProviderForm } from "./ProviderForm.ts";

export const OidcSettings = Html.component({
  name: "OidcSettings",
  props: Schema.Struct({ route: AppRoute.subset(["Oidc"]) }),
  model: Schema.Null,
  message: Schema.Never,
  queries: { fleet: fleetQuery, auth: { query: LiveAuth, args: () => ({}) } },
})
  .make({
    init: () => null,
    update: () => null,
    view: (h) => {
      const auth = h.queries.auth;
      const settings = AsyncResult.isSuccess(auth) ? auth.value : null;

      return SidebarPage(h, {
        title: "OpenID Connect",
        parents: [{ label: "Authentication", href: AppRoute.Authentication.href() }],
        content: [
          settings === null && waitingForHub(h, h.queries.fleet, "settings"),
          settings?._tag === "Failed" &&
            h.p
              .attr("role", "alert")
              .class("py-16 text-center text-sm text-danger")
              .children(settings.message),
          settings?._tag === "Ready" &&
            ProviderForm(h, {
              key: "provider",
              props: {
                settings: settings.value,
                turningOn: h.props.route.search.enable === true && !settings.value.provider,
                origin: window.location.origin,
              },
            }),
        ],
      });
    },
  })
  .pipe(Component.provide(LiveAuth.layer));
