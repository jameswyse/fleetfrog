import { Component } from "effect/ui";

import { AccountPage } from "#/features/account/AccountPage.ts";
import { HistoryPage } from "#/features/activity/HistoryPage.ts";
import { RunningPage } from "#/features/activity/RunningPage.ts";
import { ArchivePage } from "#/features/cleanup/ArchivePage.ts";
import { TrashPage } from "#/features/cleanup/TrashPage.ts";
import { FleetSettings } from "#/features/fleet/FleetSettings.ts";
import { MachineSettings } from "#/features/fleet/MachineSettings.ts";
import { PairMachine } from "#/features/fleet/PairMachine.ts";
import { History } from "#/features/history/History.ts";
import { RepositoriesPage } from "#/features/projects/RepositoriesPage.ts";
import { AuthenticationSettings } from "#/features/settings/access/AuthenticationSettings.ts";
import { OidcSettings } from "#/features/settings/access/OidcSettings.ts";
import { UsersSettings } from "#/features/settings/access/UsersSettings.ts";
import { CleanupSettings } from "#/features/settings/cleanup/CleanupSettings.ts";
import { IntegrationsSettings } from "#/features/settings/integrations/IntegrationsSettings.ts";
import { T3CodeSettings } from "#/features/settings/integrations/T3CodeSettings.ts";
import { ScanningSettings } from "#/features/settings/scanning/ScanningSettings.ts";

import { AppRoute } from "./routes.ts";

import type { Html } from "effect/ui/html";

const Projects = Component.lazy("Projects", () =>
  import("#/features/privateProjects/Projects.ts").then((module) => module.Projects),
);

export function page<M>(
  h: Html.H<M>,
  current: AppRoute,
  owner: string | null,
  preferences: { slower: boolean },
) {
  const key = AppRoute.printPath(current);

  const projects = () =>
    owner === null
      ? null
      : h.div.class("flex flex-1 flex-col").children(
          Projects(h, {
            fallback: (result) =>
              h.p
                .class("p-4")
                .attr("role", "status")
                .children(
                  result._tag === "Failure"
                    ? "Couldn't load Projects. Reload the page to try again."
                    : "Loading Projects…",
                ),
            key,
            props: { owner, groups: current._tag === "Groups", slower: preferences.slower },
          }),
        );

  return AppRoute.match(current, {
    Repositories: (route) => RepositoriesPage(h, { key, props: { route } }),
    Account: (route) => AccountPage(h, { key, props: { route } }),
    Activity: (route) => HistoryPage(h, { key, props: { route } }),
    Running: (route) => RunningPage(h, { key, props: { route } }),
    Archive: (route) => ArchivePage(h, { key, props: { route } }),
    Trash: (route) => TrashPage(h, { key, props: { route } }),
    Scanning: (route) => ScanningSettings(h, { key, props: { route } }),
    CleanupSettings: (route) => CleanupSettings(h, { key, props: { route } }),
    Authentication: (route) => AuthenticationSettings(h, { key, props: { route } }),
    Users: (route) => UsersSettings(h, { key, props: { route } }),
    Oidc: (route) => OidcSettings(h, { key, props: { route } }),
    Integrations: (route) => IntegrationsSettings(h, { key, props: { route } }),
    T3Code: (route) => T3CodeSettings(h, { key, props: { route } }),
    Fleet: (route) => FleetSettings(h, { key, props: { route } }),
    Machine: (route) => MachineSettings(h, { key, props: { route } }),
    Pair: (route) => PairMachine(h, { key, props: { route } }),

    Projects: projects,
    Groups: projects,
    History: () => (owner === null ? null : h.div(History(h, { key, props: { owner } }))),
    NotFound: () => h.h1("Page not found"),
    Login: () => null,
    Settings: () => null,
    Cleanup: () => null,
  });
}
