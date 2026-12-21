import { localPath } from "@fleetfrog/protocol/dashboard/auth";

import { AppRoute } from "./routes.ts";

import type { Role } from "@fleetfrog/protocol/domain/user";

const adminPath = /^\/(settings|fleet|cleanup)(\/|$)/u;

export function startPage(access: Role | "Open") {
  return access === "user" ? AppRoute.Repositories.href() : AppRoute.Fleet.href();
}

export function redirectFor(
  route: AppRoute,
  access: Role | "SignedOut" | "Open" | "Unreachable",
  hash = "",
) {
  if (access === "Unreachable") {
    return null;
  }

  if (access === "SignedOut") {
    return route._tag === "Login"
      ? null
      : AppRoute.Login.href({ search: { redirect: AppRoute.print(route) + hash } });
  }

  const start = startPage(access);

  if (route._tag === "Home") {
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

  if (route._tag === "Groups" || route._tag === "History" || route._tag === "Projects") {
    return access === "admin" || access === "user" ? null : start;
  }

  const path = AppRoute.printPath(route);

  if (access === "user" && adminPath.test(path)) {
    return start;
  }

  if (route._tag === "Settings") {
    return AppRoute.Scanning.href();
  }

  if (route._tag === "Cleanup") {
    return AppRoute.Archive.href();
  }

  return null;
}
