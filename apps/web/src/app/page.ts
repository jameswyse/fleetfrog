import { AccountPage } from "#/features/account/AccountPage.ts";
import { ArchivePage } from "#/features/archive/ArchivePage.ts";
import { FleetPage, type FleetRoute } from "#/features/fleet/FleetPage.ts";
import { LibraryPage, type LibraryPageRoute } from "#/features/library/LibraryPage.ts";
import { Projects } from "#/features/projects/Projects.ts";
import { RepositoriesPage } from "#/features/repositories/RepositoriesPage.ts";
import { SessionsPage, type SessionsPageRoute } from "#/features/sessions/SessionsPage.ts";
import { AuthenticationSettings } from "#/features/settings/access/AuthenticationSettings.ts";
import { OidcSettings } from "#/features/settings/access/OidcSettings.ts";
import { UsersSettings } from "#/features/settings/access/UsersSettings.ts";
import { AuditLogPage } from "#/features/settings/auditLog/AuditLogPage.ts";
import { RunningPage } from "#/features/settings/auditLog/RunningPage.ts";
import { AutomationSettings } from "#/features/settings/automation/AutomationSettings.ts";
import { BackupsPage } from "#/features/settings/backups/BackupsPage.ts";
import { CleanupSettings } from "#/features/settings/cleanup/CleanupSettings.ts";
import { ClientSettings } from "#/features/settings/clients/ClientSettings.ts";
import { GithubPage } from "#/features/settings/github/GithubPage.ts";
import { LibrarySettings } from "#/features/settings/library/LibrarySettings.ts";
import { PriceSettings } from "#/features/settings/prices/PriceSettings.ts";
import { BoatPage } from "#/features/settings/sandboxes/BoatPage.ts";
import { ExeDevPage } from "#/features/settings/sandboxes/ExeDevPage.ts";
import { FlyPage } from "#/features/settings/sandboxes/FlyPage.ts";
import { ScanningSettings } from "#/features/settings/scanning/ScanningSettings.ts";
import { SessionSettings } from "#/features/settings/sessions/SessionSettings.ts";
import { TailscalePage } from "#/features/settings/tailscale/TailscalePage.ts";
import { TrashPage } from "#/features/trash/TrashPage.ts";
import { UsagePage } from "#/features/usage/UsagePage.ts";

import { startPage } from "./redirectFor.ts";
import { AppRoute } from "./routes.ts";

import type { Html } from "effect/ui/html";

import type { ProjectsRoute } from "#/features/projects/projectSelection.ts";
import type { User } from "@fleetfrog/protocol/domain/user";

export function page<M>(
  h: Html.H<M>,
  current: AppRoute,
  user: Pick<User, "id" | "role"> | null,
  revision: number,
) {
  const owner = user?.id ?? null;
  const key = `${revision}:${AppRoute.printPath(current)}`;

  const fleet = (route: typeof FleetRoute.Type) =>
    FleetPage(h, { key: `${revision}:fleet`, props: { route, owner } });

  const projects = (route: ProjectsRoute) =>
    owner === null
      ? null
      : h.div
          .class("flex flex-1 flex-col")
          .children(Projects(h, { key: `${revision}:projects`, props: { owner, route } }));

  const sessions = (route: typeof SessionsPageRoute.Type) =>
    owner === null
      ? null
      : SessionsPage(h, { key: `${revision}:sessions`, props: { owner, route } });

  const library = (route: LibraryPageRoute) =>
    owner === null ? null : LibraryPage(h, { key: `${revision}:library`, props: { owner, route } });

  return AppRoute.match(current, {
    Repositories: (route) => RepositoriesPage(h, { key, props: { route } }),
    Account: (route) => AccountPage(h, { key, props: { route } }),
    AuditLog: (route) => AuditLogPage(h, { key, props: { route, admin: user?.role === "admin" } }),
    Running: (route) => RunningPage(h, { key, props: { route } }),
    Archive: (route) => ArchivePage(h, { key, props: { route } }),
    Trash: () => TrashPage(h, { key, props: { owner, admin: user?.role !== "user" } }),
    Scanning: (route) => ScanningSettings(h, { key, props: { route } }),
    CleanupSettings: (route) => CleanupSettings(h, { key, props: { route } }),
    AutomationSettings: (route) => AutomationSettings(h, { key, props: { route } }),
    SessionSettings: () => owner && h.div.key(key).children(SessionSettings(h, { owner })),
    PriceSettings: () => owner && PriceSettings(h, { key, props: { owner } }),
    LibrarySettings: () => owner && LibrarySettings(h, { key, props: { owner } }),
    BackupSettings: () => BackupsPage(h, { key, props: {} }),
    GithubSettings: () => GithubPage(h, { key, props: {} }),
    BoatSettings: () => BoatPage(h, { key, props: {} }),
    ExeDevSettings: () => ExeDevPage(h, { key, props: {} }),
    FlySettings: () => FlyPage(h, { key, props: {} }),
    TailscaleSettings: () => TailscalePage(h, { key, props: {} }),
    ClientSettings: () => owner && h.div(ClientSettings(h, { key, props: { owner } })),
    Authentication: (route) => AuthenticationSettings(h, { key, props: { route } }),
    Users: (route) => UsersSettings(h, { key, props: { route } }),
    Oidc: (route) => OidcSettings(h, { key, props: { route } }),
    Fleet: fleet,
    Machine: fleet,
    Pair: fleet,

    Projects: projects,
    Project: projects,
    Sessions: sessions,
    Session: sessions,
    Library: library,
    LibraryItem: library,
    LibraryVersion: library,
    History: () => null,
    RetiredActivity: () => null,
    RetiredRunning: () => null,
    Usage: (route) =>
      owner === null ? null : UsagePage(h, { key: `${revision}:usage`, props: { owner, route } }),
    Home: () => null,
    NotFound: () =>
      h.div
        .class("flex flex-1 flex-col items-center justify-center gap-4 px-4 py-10 text-center")
        .children(
          h.h1.class("text-lg font-semibold").children("Page not found"),
          h.a
            .attr("href", startPage(user?.role ?? "Open"))
            .class("text-sm font-medium text-accent-text hover:underline")
            .children(user?.role === "user" ? "Go to Repos" : "Go to Fleet"),
        ),
    Login: () => null,
    SetUp: () => null,
    ClientSignIn: () => null,
    Settings: () => null,
    Cleanup: () => null,
    CleanupArchive: () => null,
    CleanupTrash: () => null,
    LibraryTrash: () => null,
  });
}
