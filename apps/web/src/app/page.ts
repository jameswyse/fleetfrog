import { Component } from "effect/ui";

import { AccountPage } from "#/features/account/AccountPage.ts";
import { ArchivePage } from "#/features/archive/ArchivePage.ts";
import { FleetPage, type FleetRoute } from "#/features/fleet/FleetPage.ts";
import { RepositoriesPage } from "#/features/repositories/RepositoriesPage.ts";
import { SessionsPage, type SessionsPageRoute } from "#/features/sessions/SessionsPage.ts";
import { AuthenticationSettings } from "#/features/settings/access/AuthenticationSettings.ts";
import { OidcSettings } from "#/features/settings/access/OidcSettings.ts";
import { UsersSettings } from "#/features/settings/access/UsersSettings.ts";
import { AuditLogPage } from "#/features/settings/auditLog/AuditLogPage.ts";
import { RunningPage } from "#/features/settings/auditLog/RunningPage.ts";
import { CleanupSettings } from "#/features/settings/cleanup/CleanupSettings.ts";
import { ClientSettings } from "#/features/settings/clients/ClientSettings.ts";
import { LibrarySettings } from "#/features/settings/library/LibrarySettings.ts";
import { ScanningSettings } from "#/features/settings/scanning/ScanningSettings.ts";
import { SessionSettings } from "#/features/settings/sessions/SessionSettings.ts";
import { TrashPage } from "#/features/trash/TrashPage.ts";

import { AppRoute } from "./routes.ts";

import type { Html } from "effect/ui/html";

import type { LibraryPageRoute } from "#/features/library/LibraryPage.ts";
import type { ProjectsRoute } from "#/features/projects/projectSelection.ts";
import type { User } from "@fleetfrog/protocol/domain/user";

const Projects = Component.lazy("Projects", () =>
  import("#/features/projects/Projects.ts").then((module) => module.Projects),
);

const Library = Component.lazy("Library", () =>
  import("#/features/library/LibraryPage.ts").then((module) => module.LibraryPage),
);

const Usage = Component.lazy("Usage", () =>
  import("#/features/usage/UsagePage.ts").then((module) => module.UsagePage),
);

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
            key: `${revision}:projects`,
            props: { owner, route },
          }),
        );

  const sessions = (route: typeof SessionsPageRoute.Type) =>
    owner === null
      ? null
      : SessionsPage(h, { key: `${revision}:sessions`, props: { owner, route } });

  const library = (route: LibraryPageRoute) =>
    owner === null
      ? null
      : Library(h, {
          key: `${revision}:library`,
          props: { owner, route },
          fallback: (result) =>
            h.p
              .class("p-4")
              .attr("role", "status")
              .children(
                result._tag === "Failure"
                  ? "Couldn't load the Library. Reload the page to try again."
                  : "Loading the Library…",
              ),
        });

  return AppRoute.match(current, {
    Repositories: (route) => RepositoriesPage(h, { key, props: { route } }),
    Account: (route) => AccountPage(h, { key, props: { route } }),
    AuditLog: (route) => AuditLogPage(h, { key, props: { route } }),
    Running: (route) => RunningPage(h, { key, props: { route } }),
    Archive: (route) => ArchivePage(h, { key, props: { route } }),
    Trash: () => TrashPage(h, { key, props: { owner, admin: user?.role !== "user" } }),
    Scanning: (route) => ScanningSettings(h, { key, props: { route } }),
    CleanupSettings: (route) => CleanupSettings(h, { key, props: { route } }),
    SessionSettings: () =>
      user &&
      h.div.key(key).children(SessionSettings(h, { owner: user.id, admin: user.role === "admin" })),
    LibrarySettings: () => owner && LibrarySettings(h, { key, props: { owner } }),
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
      owner === null
        ? null
        : Usage(h, {
            key: `${revision}:usage`,
            props: { owner, route },
            fallback: (result) =>
              h.p
                .class("p-4")
                .attr("role", "status")
                .children(
                  result._tag === "Failure"
                    ? "Couldn't load Usage. Reload the page to try again."
                    : "Loading usage…",
                ),
          }),
    Home: () => null,
    NotFound: () => h.h1("Page not found"),
    Login: () => null,
    ClientSignIn: () => null,
    Settings: () => null,
    Cleanup: () => null,
    CleanupArchive: () => null,
    CleanupTrash: () => null,
    LibraryTrash: () => null,
  });
}
