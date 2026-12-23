import { Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { page } from "#/app/page.ts";
import { startPage } from "#/app/redirectFor.ts";
import { AppRoute, besideSettingsMenu } from "#/app/routes.ts";
import { LiveFleet, LiveRuns } from "#/rpc/Hub.ts";
import { Button, Spinner } from "#/ui/Button.ts";
import { Logo } from "#/ui/Logo.ts";
import { SidebarLayout } from "#/ui/SidebarLayout.ts";
import { agentsBehindHub } from "@fleetfrog/protocol/domain/agentUpdate";
import { User } from "@fleetfrog/protocol/domain/user";

import { CurrentPreferences } from "../preferences/PreferencesService.ts";
import { HubStatus } from "./HubStatus.ts";
import { sidebar } from "./sidebar.ts";
import { UserMenu } from "./UserMenu.ts";

const Message = UiSchema.TaggedEnum({ RequestedReload: {}, ChangedViewer: {} });

export const Reload = Command.make("web/Reload", { args: {} }, () =>
  Effect.sync(() => window.location.reload()),
);

const args = () => ({});

export const AppShell = Html.component({
  name: "AppShell",
  model: Schema.Struct({ pageRevision: Schema.Int }),
  message: Message,
  props: Schema.Struct({
    route: AppRoute,
    account: Schema.Union([User, Schema.Literals(["Open", "Unreachable"])]),
  }),
  queries: {
    hub: { query: LiveFleet, args },
    runs: { query: LiveRuns, args },
    preferences: { query: CurrentPreferences, args },
  },
}).make({
  init: () => ({ pageRevision: 0 }),
  onPropsChange: ({ account }, previous) =>
    previous.account !== "Open" &&
    previous.account !== "Unreachable" &&
    (account === "Open" || account === "Unreachable" || previous.account.id !== account.id)
      ? Message.ChangedViewer()
      : undefined,
  update: {
    ChangedViewer: ($) => $.evolve({ pageRevision: $.model.pageRevision + 1 }),
    RequestedReload: ($) => $.run(Reload.make({}).pipe(Command.asNoop)),
  },
  view: (h, { pageRevision }) => {
    const { route, account } = h.props;
    const { hub, runs, preferences } = h.queries;
    const state = AsyncResult.isSuccess(hub) ? hub.value : null;

    const upgradeNotice =
      state?.status === "Outdated" &&
      h.div
        .key("upgrade-notice")
        .class(
          "flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-changes/30 bg-changes-soft px-4 py-2 text-sm text-changes sm:px-6",
        )
        .children(
          h.p
            .attr("role", "status")
            .class("font-medium")
            .children("FleetFrog was updated. Reload the page to keep using it."),
          Button(h, { onPress: Message.RequestedReload() }).children("Reload"),
        );

    if (account === "Unreachable") {
      return h.main(
        upgradeNotice ||
          h.p
            .attr("role", "status")
            .class("grid min-h-dvh place-content-center p-6 text-center text-sm text-ink-muted")
            .children("Can't check your sign-in status. Retrying…"),
      );
    }

    const user = account === "Open" ? null : account;
    const fleet = state?.snapshot?.fleet ?? null;
    const active = AsyncResult.isSuccess(runs) ? runs.value.active.length : 0;
    const prefs = AsyncResult.isSuccess(preferences) ? preferences.value : null;
    const admin = user === null || user.role === "admin";
    const path = AppRoute.printPath(route);

    const link = (href: string, label: string, notice = false) =>
      h.li.key(href).children(
        h.a
          .attrs({
            href,
            "aria-current": path === href || path.startsWith(href + "/") ? "page" : undefined,
          })
          .class(
            "flex items-center gap-1.5 rounded-md px-2 py-1.5 sm:px-3 lg:px-2 xl:px-3 text-sm text-ink-muted hover:bg-surface-raised hover:text-ink aria-[current=page]:bg-surface-raised aria-[current=page]:text-ink",
          )
          .children(
            label,
            notice && h.span.attr("aria-hidden", "true").class("size-1.5 rounded-full bg-changes"),
            notice && h.span.class("sr-only").children(", updates available"),
          ),
      );

    const body = page(h, route, user, pageRevision);

    const withSidebar = besideSettingsMenu(route);

    return h.div.class("flex min-h-dvh flex-col has-[[data-fills-viewport]]:h-dvh").children(
      h.a
        .attrs({ href: "#content", rel: "external" })
        .class(
          "sr-only focus:not-sr-only focus:absolute focus:start-4 focus:top-4 focus:z-10 focus:rounded-md focus:bg-surface focus:px-3 focus:py-2",
        )
        .children("Skip to content"),
      h.header
        .class(
          "app-header sticky top-0 z-[5] border-b border-line bg-surface/90 backdrop-blur lg:h-(--app-header-height)",
        )
        .children(
          h.div
            .class(
              "flex flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3 sm:px-6 lg:h-full lg:flex-nowrap lg:py-0",
            )
            .children(
              h.a
                .attr("href", startPage(user?.role ?? "Open"))
                .class("flex items-center rounded-md")
                .children(Logo(h, "h-7 w-auto")),
              h.nav
                .attr("aria-label", "Main")
                .children(
                  h.ul
                    .class("flex flex-wrap gap-1")
                    .children(
                      admin &&
                        link(
                          AppRoute.Fleet.href(),
                          "Fleet",
                          fleet !== null && agentsBehindHub(fleet) > 0,
                        ),
                      user && link(AppRoute.Projects.href(), "Projects"),
                      user && link(AppRoute.Library.href(), "Library"),
                      user && link(AppRoute.Usage.href(), "Usage"),
                      user && link(AppRoute.Sessions.href(), "Sessions"),
                      link(AppRoute.Repositories.href(), "Repos"),
                      link(AppRoute.Settings.href(), "Settings"),
                    ),
                ),
              h.div.class("ms-auto flex flex-wrap items-center gap-x-4 gap-y-2").children(
                HubStatus(h, {
                  props: {
                    status: state?.status ?? "Connecting",
                    stale:
                      state?.status === "Reconnecting" || state?.status === "Restarting"
                        ? (state.snapshot?.receivedAt ?? null)
                        : null,
                  },
                }),
                active > 0 &&
                  h.a
                    .attr("href", AppRoute.Running.href())
                    .class(
                      "flex items-center gap-2 rounded-md px-2 py-1.5 text-sm text-sync hover:bg-surface-raised",
                    )
                    .children(
                      Spinner(h),
                      h.span(
                        h.span.class("sr-only").children("Actions: "),
                        String(active) + " running",
                      ),
                    ),
                UserMenu(h, {
                  key: user?.id ?? "open",
                  props: {
                    user,
                    version: fleet?.hubVersion ?? null,
                    colorScheme: prefs?.colorScheme ?? "system",
                  },
                }),
              ),
            ),
        ),
      h.main
        .attrs({ id: "content", tabindex: "-1" })
        .class("flex min-h-0 flex-1 flex-col")
        .children(
          upgradeNotice,
          user === null &&
            h.p
              .class(
                "border-b border-changes/30 bg-changes-soft px-4 py-2 text-sm text-changes sm:px-6",
              )
              .children(
                "Sign-in is off, so anyone who can open this page can use it as an admin. To turn it on, remove FLEETFROG_AUTH_MODE from the hub's environment and deploy it again.",
              ),
          withSidebar
            ? SidebarLayout(
                h,
                sidebar(
                  h,
                  route,
                  { fleet, account: user === null ? "Open" : user.role },
                  AsyncResult.isSuccess(runs) ? runs.value.activeBatches.length : 0,
                ),
                body,
              )
            : body,
        ),
    );
  },
});
