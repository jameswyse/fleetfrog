import { localPath } from "@fleetfrog/protocol/dashboard/auth";

import { AppRoute, libraryTrashHref } from "./routes.ts";

import type { Role } from "@fleetfrog/protocol/domain/user";

const signedInAdminPages: ReadonlyArray<AppRoute["_tag"]> = [
  "Authentication",
  "Users",
  "Oidc",
  "BackupSettings",
  "GithubSettings",
  "BoatSettings",
  "ExeDevSettings",
  "FlySettings",
  "TailscaleSettings",
  "SessionSettings",
  "PriceSettings",
];

const ownerPages: ReadonlyArray<AppRoute["_tag"]> = [
  "Projects",
  "Project",
  "Sessions",
  "Session",
  "Library",
  "LibrarySettings",
  "LibraryItem",
  "LibraryVersion",
  "LibraryCompare",
  "Usage",
  "Limits",
  "Insights",
  "ClientSettings",
];

const everyonesSettings: ReadonlyArray<AppRoute["_tag"]> = ["AuditLog", "Running"];

const adminPath = /^\/(settings|fleet|repos\/(archive|clean-up))(\/|$)/u;

export function startPage(access: Role | "Open") {
  return access === "user" ? AppRoute.Repositories.href() : AppRoute.Fleet.href();
}

export function settingsPage(access: Role | "Open") {
  return access === "user" ? AppRoute.ClientSettings.href() : AppRoute.Scanning.href();
}

function sessionsAddress(route: AppRoute) {
  if (route._tag !== "History") {
    return null;
  }

  const { view, list = "all", session, from, event } = route.search;

  if (view === "sources") {
    return AppRoute.SessionSettings.href();
  }

  if (session !== undefined) {
    const at = event ?? from;

    return AppRoute.Session.href({ params: { session }, search: at === undefined ? {} : { at } });
  }

  return AppRoute.Sessions.href({ search: list === "all" ? {} : { projects: [list] } });
}

function usageTabAddress(route: AppRoute) {
  return route._tag === "Project" &&
    route.search.measure !== undefined &&
    route.search.tab === undefined
    ? AppRoute.Project.href({ ...route, search: { ...route.search, tab: "usage" } })
    : null;
}

const movedPages: ReadonlyMap<AppRoute["_tag"], string> = new Map([
  ["Cleanup", AppRoute.Trash.href()],
  ["CleanupTrash", AppRoute.Trash.href()],
  ["CleanupArchive", AppRoute.Archive.href()],
  ["LibraryTrash", libraryTrashHref],
  ["RetiredVersions", AppRoute.Fleet.href({ search: { compare: true } })],
]);

export function redirectFor(
  route: AppRoute,
  access: Role | "NotSetUp" | "SignedOut" | "Open" | "Unreachable",
  hash = "",
) {
  if (access === "Unreachable") {
    return null;
  }

  if (access === "NotSetUp") {
    return route._tag === "SetUp" ? null : AppRoute.SetUp.href();
  }

  if (access === "SignedOut") {
    return route._tag === "Login" || route._tag === "SetUp"
      ? null
      : AppRoute.Login.href({ search: { redirect: AppRoute.print(route) + hash } });
  }

  const moved = movedPages.get(route._tag);

  if (moved !== undefined) {
    return moved;
  }

  const start = startPage(access);

  if (route._tag === "Home" || route._tag === "SetUp") {
    return start;
  }

  if (route._tag === "Login") {
    const href = localPath(route.search.redirect);

    return AppRoute.parse(href).pipe((option) =>
      option._tag === "None" || option.value._tag === "Login" || option.value._tag === "Home"
        ? start
        : href,
    );
  }

  if (route._tag === "RetiredActivity") {
    return AppRoute.AuditLog.href({ search: route.search });
  }

  if (route._tag === "RetiredRunning") {
    return AppRoute.Running.href({ search: route.search });
  }

  const earlierAddress = sessionsAddress(route) ?? usageTabAddress(route);

  if (earlierAddress !== null || ownerPages.includes(route._tag)) {
    return access === "admin" || access === "user" ? earlierAddress : start;
  }

  if (access === "Open" && signedInAdminPages.includes(route._tag)) {
    return start;
  }

  if (route._tag === "Settings") {
    return settingsPage(access);
  }

  const path = AppRoute.printPath(route);

  if (access === "user" && adminPath.test(path) && !everyonesSettings.includes(route._tag)) {
    return { _tag: "Denied", fallback: AppRoute.Repositories() } as const;
  }

  return null;
}
