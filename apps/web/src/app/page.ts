import { Component } from "effect/ui";

import { PageFallback } from "./PageFallback.ts";
import { startPage } from "./redirectFor.ts";
import { AppRoute } from "./routes.ts";

import type { Html } from "effect/ui/html";

import type { FleetRoute } from "#/features/fleet/FleetPage.ts";
import type { LibraryPageRoute } from "#/features/library/LibraryPage.ts";
import type { ProjectsRoute } from "#/features/projects/projectSelection.ts";
import type { AskedSearch } from "#/features/sessions/askedSearch.ts";
import type { SessionsPageRoute } from "#/features/sessions/SessionsPage.ts";
import type { SkillsPageRoute } from "#/features/skills/SkillsPage.ts";
import type { User } from "@fleetfrog/protocol/domain/user";

const AccountPage = Component.lazy("AccountPage", () =>
  import("#/features/account/AccountPage.ts").then((module) => module.AccountPage),
);

const ArchivePage = Component.lazy("ArchivePage", () =>
  import("#/features/archive/ArchivePage.ts").then((module) => module.ArchivePage),
);

const ContainersPage = Component.lazy("ContainersPage", () =>
  import("#/features/containers/ContainersPage.ts").then((m) => m.ContainersPage),
);

const AlertsPage = Component.lazy("AlertsPage", () =>
  import("#/features/alerts/AlertsPage.ts").then((module) => module.AlertsPage),
);

const LimitsPage = Component.lazy("LimitsPage", () =>
  import("#/features/limits/LimitsPage.ts").then((module) => module.LimitsPage),
);

const FleetPage = Component.lazy("FleetPage", () =>
  import("#/features/fleet/FleetPage.ts").then((module) => module.FleetPage),
);

const LibraryPage = Component.lazy("LibraryPage", () =>
  import("#/features/library/LibraryPage.ts").then((module) => module.LibraryPage),
);

const SkillsPage = Component.lazy("SkillsPage", () =>
  import("#/features/skills/SkillsPage.ts").then((module) => module.SkillsPage),
);

const Projects = Component.lazy("Projects", () =>
  import("#/features/projects/Projects.ts").then((module) => module.Projects),
);

const SyncToT3CodePage = Component.lazy("SyncToT3CodePage", () =>
  import("#/features/t3Projects/SyncToT3CodePage.ts").then((module) => module.SyncToT3CodePage),
);

const PullRequestsPage = Component.lazy("PullRequestsPage", () =>
  import("#/features/repositories/pulls/PullRequestsPage.ts").then(
    (module) => module.PullRequestsPage,
  ),
);

const CleanUpPage = Component.lazy("CleanUpPage", () =>
  import("#/features/repositories/cleanup/CleanUpPage.ts").then((module) => module.CleanUpPage),
);

const LocalWorkPage = Component.lazy("LocalWorkPage", () =>
  import("#/features/repositories/local/LocalWorkPage.ts").then((module) => module.LocalWorkPage),
);

const RepositoriesPage = Component.lazy("RepositoriesPage", () =>
  import("#/features/repositories/RepositoriesPage.ts").then((module) => module.RepositoriesPage),
);

const SessionsPage = Component.lazy("SessionsPage", () =>
  import("#/features/sessions/SessionsPage.ts").then((module) => module.SessionsPage),
);

const AuthenticationSettings = Component.lazy("AuthenticationSettings", () =>
  import("#/features/settings/access/AuthenticationSettings.ts").then(
    (module) => module.AuthenticationSettings,
  ),
);

const OidcSettings = Component.lazy("OidcSettings", () =>
  import("#/features/settings/access/OidcSettings.ts").then((module) => module.OidcSettings),
);

const UsersSettings = Component.lazy("UsersSettings", () =>
  import("#/features/settings/access/UsersSettings.ts").then((module) => module.UsersSettings),
);

const AuditLogPage = Component.lazy("AuditLogPage", () =>
  import("#/features/settings/auditLog/AuditLogPage.ts").then((module) => module.AuditLogPage),
);

const PriceSettings = Component.lazy("PriceSettings", () =>
  import("#/features/settings/prices/PriceSettings.ts").then((module) => module.PriceSettings),
);

const RunningPage = Component.lazy("RunningPage", () =>
  import("#/features/settings/auditLog/RunningPage.ts").then((module) => module.RunningPage),
);

const AutomationSettings = Component.lazy("AutomationSettings", () =>
  import("#/features/settings/automation/AutomationSettings.ts").then(
    (module) => module.AutomationSettings,
  ),
);

const BackupsPage = Component.lazy("BackupsPage", () =>
  import("#/features/settings/backups/BackupsPage.ts").then((module) => module.BackupsPage),
);

const TracingSettings = Component.lazy("TracingSettings", () =>
  import("#/features/settings/tracing/TracingSettings.ts").then((module) => module.TracingSettings),
);

const AlertSettings = Component.lazy("AlertSettings", () =>
  import("#/features/settings/alerts/AlertSettings.ts").then((module) => module.AlertSettings),
);

const CleanupSettings = Component.lazy("CleanupSettings", () =>
  import("#/features/settings/cleanup/CleanupSettings.ts").then((module) => module.CleanupSettings),
);

const ClientSettings = Component.lazy("ClientSettings", () =>
  import("#/features/settings/clients/ClientSettings.ts").then((module) => module.ClientSettings),
);

const GithubPage = Component.lazy("GithubPage", () =>
  import("#/features/settings/github/GithubPage.ts").then((module) => module.GithubPage),
);

const LibrarySettings = Component.lazy("LibrarySettings", () =>
  import("#/features/settings/library/LibrarySettings.ts").then((module) => module.LibrarySettings),
);

const BoatPage = Component.lazy("BoatPage", () =>
  import("#/features/settings/sandboxes/BoatPage.ts").then((module) => module.BoatPage),
);

const ExeDevPage = Component.lazy("ExeDevPage", () =>
  import("#/features/settings/sandboxes/ExeDevPage.ts").then((module) => module.ExeDevPage),
);

const FlyPage = Component.lazy("FlyPage", () =>
  import("#/features/settings/sandboxes/FlyPage.ts").then((module) => module.FlyPage),
);

const AboutPage = Component.lazy("AboutPage", () =>
  import("#/features/settings/about/AboutPage.ts").then((module) => module.AboutPage),
);

const ScanningSettings = Component.lazy("ScanningSettings", () =>
  import("#/features/settings/scanning/ScanningSettings.ts").then(
    (module) => module.ScanningSettings,
  ),
);

const AgentSettings = Component.lazy("AgentSettings", () =>
  import("#/features/settings/agents/AgentSettings.ts").then((module) => module.AgentSettings),
);

const SessionSettings = Component.lazy("SessionSettings", () =>
  import("#/features/settings/sessions/SessionSettings.ts").then(
    (module) => module.SessionSettings,
  ),
);

const TailscalePage = Component.lazy("TailscalePage", () =>
  import("#/features/settings/tailscale/TailscalePage.ts").then((module) => module.TailscalePage),
);

const RepositoryTrashPage = Component.lazy("RepositoryTrashPage", () =>
  import("#/features/trash/RepositoryTrashPage.ts").then((module) => module.RepositoryTrashPage),
);

const TrashPage = Component.lazy("TrashPage", () =>
  import("#/features/trash/TrashPage.ts").then((module) => module.TrashPage),
);

const InsightsPage = Component.lazy("InsightsPage", () =>
  import("#/features/insights/InsightsPage.ts").then((module) => module.InsightsPage),
);

const UsagePage = Component.lazy("UsagePage", () =>
  import("#/features/usage/UsagePage.ts").then((module) => module.UsagePage),
);

export function page<M>(
  h: Html.H<M>,
  current: AppRoute,
  user: Pick<User, "id" | "role"> | null,
  revision: number,
  asked: AskedSearch | null,
) {
  const owner = user?.id ?? null;
  const key = `${revision}:${AppRoute.printPath(current)}`;

  const fallback = ({ _tag }: Component.Lazy.Result) =>
    PageFallback(h, { key: `${key}:${_tag}`, props: { route: current, status: _tag } });

  const fleet = (route: typeof FleetRoute.Type) =>
    FleetPage(h, { fallback, key: `${revision}:fleet`, props: { route, owner } });

  const projects = (route: ProjectsRoute) =>
    owner === null
      ? null
      : h.div.class("flex flex-1 flex-col").children(
          Projects(h, {
            fallback,
            key: `${revision}:projects`,
            props: { owner, route, admin: user?.role === "admin" },
          }),
        );

  const sessions = (route: typeof SessionsPageRoute.Type) =>
    owner === null
      ? null
      : SessionsPage(h, { fallback, key: `${revision}:sessions`, props: { owner, route, asked } });

  const library = (route: LibraryPageRoute) =>
    owner === null
      ? null
      : LibraryPage(h, { fallback, key: `${revision}:library`, props: { owner, route } });

  const skills = (route: SkillsPageRoute) =>
    owner === null
      ? null
      : SkillsPage(h, {
          fallback,
          key: `${revision}:skills`,
          props: { owner, route, admin: user?.role !== "user" },
        });

  return AppRoute.match(current, {
    Containers: (route) =>
      ContainersPage(h, {
        fallback,
        key: `${revision}:containers:${route.search.kind ?? "containers"}`,
        props: { route, admin: user?.role === "admin" },
      }),
    Repositories: (route) =>
      RepositoriesPage(h, {
        fallback,
        key,
        props: { route: AppRoute.RepositoryGrid({ search: route.search }) },
      }),
    RepositoryGrid: (route) => RepositoriesPage(h, { fallback, key, props: { route } }),
    PullRequests: (route) => PullRequestsPage(h, { fallback, key, props: { route, owner } }),
    CleanUp: (route) => CleanUpPage(h, { fallback, key, props: { route } }),
    LocalWork: (route) => LocalWorkPage(h, { fallback, key, props: { route, owner } }),
    Account: (route) => AccountPage(h, { fallback, key, props: { route } }),
    AuditLog: (route) =>
      AuditLogPage(h, { fallback, key, props: { route, admin: user?.role === "admin" } }),
    Running: (route) => RunningPage(h, { fallback, key, props: { route } }),
    Archive: (route) => ArchivePage(h, { fallback, key, props: { route } }),
    RepositoryTrash: (route) => RepositoryTrashPage(h, { fallback, key, props: { route } }),
    Trash: () => TrashPage(h, { fallback, key, props: { owner, admin: user?.role !== "user" } }),
    About: () => AboutPage(h, { fallback, key, props: { access: user?.role ?? "Open" } }),
    Scanning: (route) => ScanningSettings(h, { fallback, key, props: { route } }),
    TracingSettings: (route) => TracingSettings(h, { fallback, key, props: { route } }),
    AlertSettings: () => AlertSettings(h, { fallback, key, props: { signedIn: user !== null } }),
    CleanupSettings: (route) => CleanupSettings(h, { fallback, key, props: { route } }),
    AutomationSettings: (route) => AutomationSettings(h, { fallback, key, props: { route } }),
    AgentSettings: (route) =>
      AgentSettings(h, {
        fallback,
        key: `${key}:${route.search.machine ?? ""}`,
        props: { route, admin: user?.role === "admin" },
      }),
    SessionSettings: () => owner && SessionSettings(h, { fallback, key, props: { owner } }),
    PriceSettings: () => owner && PriceSettings(h, { fallback, key, props: { owner } }),
    LibrarySettings: () =>
      owner &&
      LibrarySettings(h, { fallback, key, props: { owner, admin: user?.role === "admin" } }),
    BackupSettings: () => BackupsPage(h, { fallback, key, props: {} }),
    GithubSettings: () => GithubPage(h, { fallback, key, props: {} }),
    BoatSettings: () => BoatPage(h, { fallback, key, props: {} }),
    ExeDevSettings: () => ExeDevPage(h, { fallback, key, props: {} }),
    FlySettings: () => FlyPage(h, { fallback, key, props: {} }),
    TailscaleSettings: () => TailscalePage(h, { fallback, key, props: {} }),
    ClientSettings: () =>
      owner &&
      h.div(ClientSettings(h, { fallback, key, props: { owner, admin: user?.role === "admin" } })),
    Authentication: (route) => AuthenticationSettings(h, { fallback, key, props: { route } }),
    Users: (route) => UsersSettings(h, { fallback, key, props: { route } }),
    Oidc: (route) => OidcSettings(h, { fallback, key, props: { route } }),
    Fleet: fleet,
    Machine: fleet,
    Pair: fleet,

    Projects: projects,
    Project: projects,
    SyncToT3Code: () => SyncToT3CodePage(h, { fallback, key, props: {} }),
    Sessions: sessions,
    Session: sessions,
    Library: library,
    LibraryItem: library,
    LibraryVersion: library,
    LibraryCompare: library,
    Skills: skills,
    SkillsDraft: skills,
    SkillsReview: skills,
    SkillsMachines: skills,
    SkillsVersions: skills,
    SkillsVersion: skills,
    Skill: skills,
    SkillEdit: skills,
    SkillUpdate: skills,
    History: () => null,
    RetiredActivity: () => null,
    RetiredRunning: () => null,
    RetiredVersions: () => null,
    Insights: (route) =>
      owner === null
        ? null
        : InsightsPage(h, {
            fallback,
            key: `${revision}:insights:${route.search.tab ?? "overview"}`,
            props: { owner, route },
          }),
    Usage: (route) =>
      owner === null
        ? null
        : UsagePage(h, {
            fallback,
            key: `${revision}:usage`,
            props: { owner, route, admin: user?.role === "admin" },
          }),
    Alerts: (route) => AlertsPage(h, { fallback, key, props: { route } }),
    Limits: () => owner && LimitsPage(h, { fallback, key, props: { owner } }),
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
    MobileSignIn: () => null,
    ClientSignIn: () => null,
    ConnectMachine: () => null,
    Approval: () => null,
    Settings: () => null,
    Cleanup: () => null,
    CleanupArchive: () => null,
    CleanupTrash: () => null,
    LibraryTrash: () => null,
  });
}
