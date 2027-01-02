import { Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, Subscription, UiSchema } from "effect/ui";
import { Html, HtmlSubscription } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";

import { page } from "#/app/page.ts";
import { PageFallback } from "#/app/PageFallback.ts";
import { startPage } from "#/app/redirectFor.ts";
import { Reload } from "#/app/reload.ts";
import { isLeavingOptionsOut, withRememberedOptions } from "#/app/rememberedRoute.ts";
import { AppRoute, besideSettingsMenu } from "#/app/routes.ts";
import { LiveFleet, LiveRuns } from "#/rpc/Hub.ts";
import { Button, Spinner } from "#/ui/Button.ts";
import { Logo } from "#/ui/Logo.ts";
import { notice } from "#/ui/notice.ts";
import { SidebarLayout } from "#/ui/SidebarLayout.ts";
import { RepositoryView } from "@fleetfrog/protocol/domain/preferences";
import { User } from "@fleetfrog/protocol/domain/user";

import { alertsQuery, currentAlerts } from "../alerts/liveAlerts.ts";
import { CommandPalette } from "../commandPalette/CommandPalette.ts";
import { OpenLibraryList } from "../library/OpenLibraryList.ts";
import { LoadedPreferences } from "../preferences/PreferencesService.ts";
import { SavePreference } from "../preferences/SavePreference.ts";
import { OpenProjectList } from "../projects/OpenProjectList.ts";
import { AskedSearch } from "../sessions/askedSearch.ts";
import { SearchText } from "../sessions/sessionQueries.ts";
import { BatchResults } from "./BatchResults.ts";
import { HubStatus } from "./HubStatus.ts";
import { LateFailures } from "./LateFailures.ts";
import { MainNavigation, SettingsLink } from "./MainNavigation.ts";
import { NameOptions } from "./NameOptions.ts";
import { ReloadNotice } from "./ReloadNotice.ts";
import { SettingsSidebar } from "./SettingsSidebar.ts";
import { Toasts } from "./Toasts.ts";
import { UpdateScreen } from "./UpdateScreen.ts";
import { UserMenu } from "./UserMenu.ts";

const Message = UiSchema.TaggedEnum({
  RequestedReload: {},
  ChangedViewer: {},
  AskedSessions: { text: SearchText },
  LeftSessions: {},
  RememberView: { selected: Schema.NullOr(RepositoryView) },
  Resized: { small: Schema.Boolean },
});

export const smallScreen = "(width < 47rem) or (height < 31rem)";

const isSessionsPage = (route: AppRoute) => route._tag === "Sessions" || route._tag === "Session";

const args = () => ({});

const adminOnly = notice("admin-only");

const AdminOnlyNotice = Html.component({
  name: "AdminOnlyNotice",
  props: Schema.Struct({ denied: Schema.Boolean, route: AppRoute }),
  model: Schema.Null,
  message: Schema.Literals(["Denied", "Left"]),
  reads: { toasts: ToastProvider },
}).make({
  init: () => null,
  subscriptions: ({ props: { denied } }) => [
    denied && Subscription.make("denied", Stream.make("Denied" as const)),
  ],
  onPropsChange: ({ denied, route }, previous) =>
    !denied && AppRoute.print(route) !== AppRoute.print(previous.route) ? "Left" : undefined,
  update: ($, message) =>
    message === "Left"
      ? $.send(ToastProvider, adminOnly.cleared)
      : $.send(ToastProvider, adminOnly.failed("Only admins can open that page.")).run(
          Router.replace(AppRoute, $.props.route).pipe(Command.asNoop),
        ),
  view: (h) => h.text(""),
});

const ShellProps = Schema.Struct({
  denied: Schema.Boolean,
  route: AppRoute,
  account: Schema.Union([User, Schema.Literals(["Open", "Unreachable"])]),
});

function selectedView(route: AppRoute) {
  if (route._tag === "PullRequests") {
    return "pull-requests";
  }

  return route._tag === "LocalWork"
    ? "local-work"
    : route._tag === "RepositoryGrid" && route.search.repo === undefined
      ? "grid"
      : null;
}

export const AppShell = Html.component({
  name: "AppShell",
  model: Schema.Struct({
    pageRevision: Schema.Int,
    asked: Schema.NullOr(AskedSearch),
    pendingView: Schema.NullOr(RepositoryView),
    small: Schema.Boolean,
  }),
  message: Message,
  props: ShellProps,
  queries: {
    hub: {
      query: LiveFleet,
      args,
      onChange: (hub) =>
        AsyncResult.isSuccess(hub) && hub.value.status === "Live"
          ? Message.RememberView({ selected: null })
          : undefined,
    },
    alerts: alertsQuery,
    runs: { query: LiveRuns, args },
    preferences: {
      query: LoadedPreferences,
      args,
      onChange: (loaded) =>
        AsyncResult.isSuccess(loaded) ? Message.RememberView({ selected: null }) : undefined,
    },
  },
})
  .make({
    init: ($) => ({
      pageRevision: 0,
      asked: null,
      pendingView: selectedView($.props.route),
      small: false,
    }),
    subscriptions: () => [
      HtmlSubscription.onMediaQuery(smallScreen, (small) => Message.Resized({ small })),
    ],
    onPropsChange: ({ route, account }, previous) => {
      if (
        previous.account !== "Open" &&
        previous.account !== "Unreachable" &&
        (account === "Open" || account === "Unreachable" || previous.account.id !== account.id)
      ) {
        return Message.ChangedViewer();
      }

      const selected = selectedView(route);

      if (selected !== null && selected !== selectedView(previous.route)) {
        return Message.RememberView({ selected });
      }

      return isSessionsPage(previous.route) && !isSessionsPage(route)
        ? Message.LeftSessions()
        : undefined;
    },
    update: {
      ChangedViewer: ($) =>
        $.evolve({ pageRevision: $.model.pageRevision + 1, asked: null, pendingView: null }),
      Resized: ($, { small }) => $.evolve({ small }),
      RememberView: ($, { selected }) => {
        const pendingView = selected ?? $.model.pendingView;

        if (pendingView === null) {
          return $.model;
        }

        const { preferences, hub } = $.queries;
        const account = $.props.account;
        const next = selected === null ? $.model : { ...$.model, asked: null };

        if (
          account === "Unreachable" ||
          !AsyncResult.isSuccess(preferences) ||
          preferences.value.owner !== (account === "Open" ? "open" : account.id)
        ) {
          return { ...next, pendingView };
        }

        const cleared = { ...next, pendingView: null };

        if (pendingView === preferences.value.preferences.repositoryView) {
          return cleared;
        }

        return AsyncResult.isSuccess(hub) && hub.value.status === "Live"
          ? $.set(cleared).run(
              SavePreference.make({ patch: { repositoryView: pendingView } }).pipe(Command.asNoop),
            )
          : { ...next, pendingView };
      },
      AskedSessions: ($, { text }) =>
        $.evolve({ asked: { text, times: ($.model.asked?.times ?? 0) + 1 } }).run(
          Router.push(AppRoute, AppRoute.Sessions()).pipe(Command.asNoop),
        ),
      LeftSessions: ($) => $.evolve({ asked: null }),
      RequestedReload: ($) => $.run(Reload.make({}).pipe(Command.asNoop)),
    },
    view: (h, { pageRevision, asked, pendingView, small }) => {
      const { route, account } = h.props;
      const { hub, runs, preferences } = h.queries;
      const state = AsyncResult.isSuccess(hub) ? hub.value : null;

      if (account === "Unreachable") {
        return h.main
          .class(
            "flex min-h-dvh flex-col items-center justify-center gap-4 p-6 text-center text-sm text-ink-muted",
          )
          .children(
            state?.status === "Outdated"
              ? [
                  h.p
                    .key("outdated")
                    .attr("role", "status")
                    .children("FleetFrog was updated. Reload the page to keep using it."),
                  Button(h, { onPress: Message.RequestedReload() }).children("Reload"),
                ]
              : h.p
                  .key("retrying")
                  .attr("role", "status")
                  .children("Can't check your sign-in status. Retrying…"),
          );
      }

      const user = account === "Open" ? null : account;
      const fleet = state?.snapshot?.fleet ?? null;
      const active = AsyncResult.isSuccess(runs) ? runs.value.active.length : 0;
      const loaded = AsyncResult.isSuccess(preferences) ? preferences.value : null;

      const ownsPreferences = loaded?.owner === (user?.id ?? "open");
      const remembering = isLeavingOptionsOut(route) ? route : null;

      const remembered =
        remembering !== null && ownsPreferences
          ? withRememberedOptions(remembering, {
              ...loaded.preferences,
              repositoryView: pendingView ?? loaded.preferences.repositoryView,
            })
          : null;

      const withSidebar = besideSettingsMenu(route);

      return ToastProvider(h, {
        props: { timeout: 8000, limit: small ? 2 : Infinity },
        view: (toasts) => {
          const body =
            remembering !== null && remembered === null
              ? PageFallback(h, { key: "remembering", props: { route, status: "Remembering" } })
              : page(h, remembered ?? route, user, pageRevision, asked);

          if (
            (route._tag === "LibraryItem" || route._tag === "LibraryVersion") &&
            route.search.standalone
          ) {
            return h.main.attr("id", "content").class("flex min-h-dvh flex-col").children(body);
          }

          return h.div
            .class(
              "flex min-h-dvh flex-col has-[[data-fills-viewport]]:h-dvh max-xs:has-[[data-fills-viewport]]:h-auto",
            )
            .children(
              h.a
                .attrs({ href: "#content", rel: "external" })
                .class(
                  "sr-only focus:not-sr-only focus:absolute focus:start-4 focus:top-4 focus:z-10 focus:rounded-md focus:bg-surface focus:px-3 focus:py-2",
                )
                .children("Skip to content"),
              h.header
                .attr("data-hub-status", state?.status ?? "Connecting")
                .class(
                  "app-header sticky short:has-[+main_[data-preview-grid]]:relative top-0 z-[5] h-(--app-header-height) border-b border-line bg-surface/90 backdrop-blur",
                )
                .children(
                  h.div
                    .class(
                      "flex h-full items-center gap-x-2 px-4 max-xs:gap-x-0 max-xs:ps-1 max-xs:pe-2 sm:px-6 md:px-4 lg:gap-x-4 lg:px-6 xl:gap-x-6",
                    )
                    .children(
                      h.a
                        .attr("href", startPage(user?.role ?? "Open"))
                        .class(
                          "flex shrink-0 items-center overflow-hidden rounded-md max-xl:w-[2.0625rem] @max-[22.5rem]/page:hidden",
                        )
                        .children(
                          h.span
                            .class(
                              "contents max-md:block max-md:w-[2.0625rem] max-md:overflow-hidden",
                            )
                            .children(Logo(h, "h-7 w-auto max-w-none shrink-0")),
                        ),
                      MainNavigation(h, {
                        key: "main",
                        props: {
                          route,
                          account: user?.role ?? "Open",
                        },
                      }),
                      h.div
                        .class(
                          "ms-auto flex min-w-0 items-center gap-x-2 max-md:shrink-0 @max-[26rem]/page:gap-x-0 md:gap-x-0 md:max-lg:justify-end lg:gap-x-2 xl:gap-x-4",
                          user?.role === "admin" && "md:max-lg:min-w-51",
                        )
                        .children(
                          CommandPalette(h, {
                            key: `search:${user?.id ?? "open"}`,
                            props: {
                              route,
                              owner: user?.id ?? null,
                              access: user?.role ?? "Open",
                            },
                            onEmit: (event) => event,
                          }),
                          HubStatus(h, {
                            props: {
                              status: state?.status ?? "Connecting",
                              stale:
                                state?.status === "Reconnecting" || state?.status === "Restarting"
                                  ? (state.snapshot?.receivedAt ?? null)
                                  : null,
                              fleet: user?.role === "user" ? null : fleet,
                              admin: user?.role !== "user",
                            },
                          }),
                          SettingsLink(h, { route, account: user?.role ?? "Open" }),
                          active > 0 &&
                            h.a
                              .attr("href", AppRoute.Running.href())
                              .class(
                                "flex shrink-0 items-center gap-2 rounded-md px-2 py-1.5 text-sm text-sync @max-[26rem]/page:px-1.5 md:max-lg:px-1.5 hover:bg-surface-raised",
                              )
                              .children(
                                Spinner(h),
                                h.span
                                  .class("@max-[26rem]/page:sr-only")
                                  .children(
                                    h.span.class("sr-only").children("Actions: "),
                                    String(active),
                                    h.span.class("max-2xl:sr-only").children(" running"),
                                  ),
                              ),
                          UserMenu(h, {
                            key: user?.id ?? "open",
                            props: {
                              user,
                              version: fleet?.hubVersion ?? null,
                              commit: fleet?.hubCommit ?? null,
                              newerVersion: fleet?.newerVersion ?? null,
                              colorScheme: loaded?.preferences.colorScheme ?? "system",
                            },
                          }),
                        ),
                    ),
                ),
              h.main
                .attrs({ id: "content", tabindex: "-1" })
                .class("flex min-h-0 flex-1 flex-col focus-visible:outline-none")
                .children(
                  user === null &&
                    h.p
                      .class(
                        "border-b border-changes/30 bg-changes-soft px-4 py-2 text-sm text-changes max-md:wrap-anywhere sm:px-6",
                      )
                      .children(
                        "Sign-in is off, so anyone who can open this page can use it as an admin. To turn it on, remove FLEETFROG_AUTH_MODE from the hub's environment and deploy it again.",
                      ),
                  withSidebar
                    ? SidebarLayout(
                        h,
                        SettingsSidebar(h, {
                          key: "settings",
                          props: {
                            route,
                            access: user?.role ?? "Open",
                            backupFailed: currentAlerts(h.queries.alerts).some(
                              ({ condition }) => condition === "backup-failed",
                            ),
                          },
                        }),
                        body,
                      )
                    : body,
                ),
              BatchResults(h, { key: "batch-results", props: { route, userId: user?.id ?? null } }),
              LateFailures(h, { key: "late-failures" }),
              !h.props.denied &&
                remembering !== null &&
                remembered !== null &&
                NameOptions(h, {
                  key: AppRoute.print(remembering),
                  props: { address: remembering, opened: remembered },
                }),
              (remembering === null || remembered !== null) &&
                AdminOnlyNotice(h, {
                  key: "admin-only",
                  props: { denied: h.props.denied, route: remembered ?? route },
                }),
              ReloadNotice(h, { key: "reload-notice" }),
              UpdateScreen(h, {
                key: "update-screen",
                props: { status: state?.status ?? "Connecting" },
              }),
              Toasts(h, toasts, { route, onReload: Message.RequestedReload() }),
            );
        },
      });
    },
  })
  .pipe(
    Component.provide([
      SavePreference.layer,
      {
        provider: OpenProjectList,
        props: ({ route, account }: typeof ShellProps.Type) => ({
          route,
          owner: account === "Open" || account === "Unreachable" ? null : account.id,
        }),
      },
      {
        provider: OpenLibraryList,
        props: ({ route }: typeof ShellProps.Type) => ({ route }),
      },
    ]),
  );
