import { Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { LoginPage } from "#/features/account/LoginPage.ts";
import { SetUpPage } from "#/features/account/SetUpPage.ts";
import { ClientSignInPage } from "#/features/clientSignIn/ClientSignInPage.ts";
import { AppShell, Reload } from "#/features/shell/AppShell.ts";
import { CurrentSession, viewer } from "#/rpc/SessionService.ts";
import { Button } from "#/ui/Button.ts";
import { pageLoadingMark, settingsLoadingMark } from "#/ui/Loading.ts";

import { redirectFor } from "./redirectFor.ts";
import { AppRoute, besideSettingsMenu, titles } from "./routes.ts";

class ReplaceLocation extends Command.Service<ReplaceLocation>()("web/ReplaceLocation", {
  args: { href: Schema.String },
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Router.Router,
      (router) =>
        ({ href }) =>
          router.navigate(href, { replace: true }).pipe(Effect.asVoid),
    ),
  );
}

function firstLoading<M>(h: Html.H<M>, route: AppRoute) {
  return besideSettingsMenu(route) ? settingsLoadingMark(h) : pageLoadingMark(h);
}

const Redirect = Html.component({
  name: "Redirect",
  props: Schema.Struct({ href: Schema.String, route: AppRoute }),
  model: Schema.Null,
  message: Schema.Never,
})
  .make({
    init: ($) => $.set(null).run(ReplaceLocation.make({ href: $.props.href }).pipe(Command.asNoop)),
    update: () => null,
    view: (h) => firstLoading(h, h.props.route),
  })
  .pipe(Component.provide(ReplaceLocation.layer));

function shellKey(route: AppRoute, owner: ReturnType<typeof viewer>) {
  return route._tag === "Authentication" ? "authentication" : (owner ?? "open");
}

const location = Schema.Struct({ route: AppRoute, hash: Schema.String });
const Message = UiSchema.TaggedEnum({ ChangedRoute: location.fields, RequestedReload: {} });

export const App = Html.component({
  name: "App",
  props: location,
  model: location,
  message: Message,
  queries: { session: { query: CurrentSession, args: () => ({}) } },
}).make({
  init: ($) => $.props,
  update: {
    ChangedRoute: ($, { route, hash }) => {
      const next = $.set({ route, hash });
      const change = [$.model.route._tag, route._tag].join(" to ");

      switch (change) {
        case "Fleet to Machine":
        case "Projects to Project":
          return next.viewTransition(["open-details"]);

        case "Machine to Fleet":
        case "Project to Projects":
          return next.viewTransition(["close-details"]);

        default:
          return next;
      }
    },
    RequestedReload: ($) => $.run(Reload.make({}).pipe(Command.asNoop)),
  },
  subscriptions: ({ model }) => [
    Router.subscription(AppRoute, model.route, (route, { hash }) =>
      Message.ChangedRoute({ route, hash }),
    ),
  ],
  head: ({ model }) => [Head.title(titles[model.route._tag] + " · FleetFrog")],
  view: (h, { route, hash }) => {
    const current = h.queries.session;

    if (!AsyncResult.isSuccess(current) || current.value._tag === "Loading") {
      return firstLoading(h, route);
    }

    const state = current.value;

    if (state._tag === "AccountChanged") {
      return h.main
        .class("mx-auto max-w-lg space-y-4 p-8")
        .children(
          h.h1
            .class("text-lg font-semibold")
            .children(h.span.attr("role", "alert").children("Your session changed")),
          h.p(
            "Reload to use the current account. If a change wasn't confirmed, check the original account before trying again.",
          ),
          Button(h, { tone: "primary", onPress: Message.RequestedReload() }).children(
            "Reload dashboard",
          ),
        );
    }

    const href = redirectFor(route, state._tag === "SignedIn" ? state.user.role : state._tag, hash);

    if (href !== null) {
      return Redirect(h, { key: href, props: { href, route } });
    }

    if (state._tag === "NotSetUp" || route._tag === "SetUp") {
      return SetUpPage(h, { props: { newHub: state._tag === "NotSetUp" } });
    }

    if (state._tag === "SignedOut") {
      return route._tag === "Login"
        ? LoginPage(h, { props: { route, methods: state.methods } })
        : firstLoading(h, route);
    }

    if (route._tag === "ClientSignIn" && state._tag !== "Unreachable") {
      const user = state._tag === "SignedIn" ? state.user : null;

      return ClientSignInPage(h, { key: user?.id ?? "open", props: { route, user } });
    }

    return AppShell(h, {
      key: shellKey(route, viewer(state)),
      props: { route, account: state._tag === "SignedIn" ? state.user : state._tag },
    });
  },
});
