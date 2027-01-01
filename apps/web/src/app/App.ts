import { Effect, Predicate, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { LoginPage } from "#/features/account/LoginPage.ts";
import { SetUpPage } from "#/features/account/SetUpPage.ts";
import { ClientSignInPage } from "#/features/clientSignIn/ClientSignInPage.ts";
import { AppShell } from "#/features/shell/AppShell.ts";
import { DashboardVersion } from "#/rpc/DashboardVersion.ts";
import { CurrentSession, viewer } from "#/rpc/SessionService.ts";
import { Button } from "#/ui/Button.ts";
import { FrogMark } from "#/ui/Logo.ts";

import { firstLoading, PageFallback } from "./PageFallback.ts";
import { redirectFor } from "./redirectFor.ts";
import { Reload, ReloadUnlessEditing } from "./reload.ts";
import { AppRoute, insightNames, titles } from "./routes.ts";

const ApprovalPage = Component.lazy("ApprovalPage", () =>
  import("#/features/approvals/ApprovalPage.ts").then((module) => module.ApprovalPage),
);

const ConnectMachinePage = Component.lazy("ConnectMachinePage", () =>
  import("#/features/connectMachine/ConnectMachinePage.ts").then(
    (module) => module.ConnectMachinePage,
  ),
);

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

const Redirect = Html.component({
  name: "Redirect",
  props: Schema.Struct({ href: Schema.String, route: AppRoute }),
  model: Schema.Null,
  message: Schema.Never,
})
  .make({
    init: ($) => $.set(null).run(ReplaceLocation.make({ href: $.props.href }).pipe(Command.asNoop)),
    update: () => null,
    view: (h) => firstLoading(h, h.props.route, "Hub"),
  })
  .pipe(Component.provide(ReplaceLocation.layer));

const location = Schema.Struct({ route: AppRoute, hash: Schema.String });

const Message = UiSchema.TaggedEnum({
  ChangedRoute: location.fields,
  RequestedReload: {},
  BecameIncompatible: {},
});

export const App = Html.component({
  name: "App",
  props: location,
  model: location,
  message: Message,
  queries: {
    session: { query: CurrentSession, args: () => ({}) },
    version: {
      query: DashboardVersion,
      args: () => ({}),
      onChange: (version) =>
        AsyncResult.isSuccess(version) && version.value === "Incompatible"
          ? Message.BecameIncompatible()
          : undefined,
    },
  },
}).make({
  init: ($) => $.props,
  update: {
    ChangedRoute: ($, { route, hash }) => {
      const { version } = $.queries;

      if (
        route._tag !== $.model.route._tag &&
        AsyncResult.isSuccess(version) &&
        version.value !== "Current"
      ) {
        return $.run(Reload.make({}).pipe(Command.asNoop));
      }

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
    BecameIncompatible: ($) => $.run(ReloadUnlessEditing.make({}).pipe(Command.asNoop)),
  },
  subscriptions: ({ model }) => [
    Router.subscription(AppRoute, model.route, (route, { hash }) =>
      Message.ChangedRoute({ route, hash }),
    ),
  ],
  head: ({ model: { route }, queries: { session } }) => {
    const signInOff = AsyncResult.isSuccess(session) && session.value._tag === "Open";
    const title = route._tag === "Account" && signInOff ? "Appearance" : titles[route._tag];

    const repositorySections: Partial<Record<AppRoute["_tag"], string>> = {
      PullRequests: "Pull requests",
      LocalWork: "Local work",
      CleanUp: "Clean up",
      RepositoryTrash: "Trash",
      RepositoryGrid: "Grid",
    };

    const repositorySection = repositorySections[route._tag];

    const section =
      route._tag === "Insights" && route.search.tab
        ? insightNames[route.search.tab]
        : repositorySection;

    return [Head.title(section ? `${section} · ${title} · FleetFrog` : `${title} · FleetFrog`)];
  },
  view: (h, { route, hash }) => {
    const current = h.queries.session;

    if (!AsyncResult.isSuccess(current) || current.value._tag === "Loading") {
      return firstLoading(h, route, "Hub");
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

    const redirect = redirectFor(
      route,
      state._tag === "SignedIn" ? state.user.role : state._tag,
      hash,
    );

    if (Predicate.isString(redirect)) {
      return Redirect(h, { key: redirect, props: { href: redirect, route } });
    }

    if (state._tag === "NotSetUp" || (state._tag === "SignedOut" && route._tag === "SetUp")) {
      return SetUpPage(h, { props: { newHub: state._tag === "NotSetUp" } });
    }

    if (state._tag === "SignedOut") {
      return route._tag === "Login"
        ? LoginPage(h, {
            props: { route, methods: state.methods, sessionEnded: state.sessionEnded === true },
          })
        : firstLoading(h, route, "Hub");
    }

    if (route._tag === "MobileSignIn" && state._tag !== "Unreachable") {
      const { challenge, state: nonce } = route.search;
      const user = state._tag === "SignedIn" ? state.user : null;

      return h.main.class("mx-auto max-w-md space-y-5 p-6 pt-16").children(
        FrogMark(h, "w-14"),
        h.h1.class("text-2xl font-semibold").children("Connect the FleetFrog app"),
        user
          ? h.form
              .attrs({ method: "post", action: "/mobile/v1/authorize" })
              .class("space-y-5")
              .children(
                h.p
                  .class("wrap-anywhere")
                  .children("Signed in as ", h.span.attr("data-personal", "").children(user.email)),
                h.p("Only continue if you started sign-in on this device."),
                h.p(
                  "The app can read your fleet, requests, usage, sessions, projects, pull requests and Library. It can also comment on Library items, edit their details and move them, including to the Archive or Trash. It can't change anything else.",
                ),
                h.p(
                  "Each time the app connects, it keeps access for another 30 days. To end access sooner, sign out in the app or disconnect this device in your profile.",
                ),
                state._tag === "SignedIn" &&
                  state.mobileNotifications &&
                  route.search.notifications === "1" &&
                  h.label
                    .class("flex min-h-11 cursor-pointer items-start gap-3")
                    .children(
                      h.input
                        .class("mt-0.5 size-5 shrink-0 accent-accent")
                        .attrs({ type: "checkbox", name: "notifications", value: "1" }),
                      "Allow notifications about approvals and limit resets on this device",
                    ),
                h.input.attrs({ type: "hidden", name: "owner", value: user.id }),
                h.input.attrs({ type: "hidden", name: "scope", value: "mobile-organize" }),
                h.input.attrs({ type: "hidden", name: "challenge", value: challenge }),
                h.input.attrs({ type: "hidden", name: "state", value: nonce }),
                Button(h, {
                  tone: "primary",
                  type: "submit",
                  className: "min-h-11 w-full",
                }).children("Connect app"),
              )
          : h.p("Turn on sign-in before connecting the app."),
      );
    }

    if (route._tag === "ClientSignIn" && state._tag !== "Unreachable") {
      const user = state._tag === "SignedIn" ? state.user : null;

      return ClientSignInPage(h, { key: user?.id ?? "open", props: { route, user } });
    }

    if (route._tag === "ConnectMachine" && state._tag !== "Unreachable") {
      return ConnectMachinePage(h, {
        fallback: ({ _tag }) =>
          PageFallback(h, { key: `loading:${_tag}`, props: { route, status: _tag } }),
        key: route.search.challenge,
        props: {
          route,
          mayAdd: state._tag === "Open" || state.user.role === "admin",
          origin: window.location.origin,
        },
      });
    }

    if (route._tag === "Approval" && state._tag !== "Unreachable") {
      const user = state._tag === "SignedIn" ? state.user : null;
      const { id } = route.params;

      return ApprovalPage(h, {
        fallback: ({ _tag }) =>
          PageFallback(h, { key: `loading:${_tag}`, props: { route, status: _tag } }),
        key: `${user?.id ?? "open"}:${id}`,
        props: { id, user },
      });
    }

    return AppShell(h, {
      key: viewer(state) ?? "open",
      props: {
        route: redirect?.fallback ?? route,
        denied: redirect?._tag === "Denied",
        account: state._tag === "SignedIn" ? state.user : state._tag,
      },
    });
  },
});
