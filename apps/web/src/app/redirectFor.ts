import { localPath } from "@fleetfrog/protocol/dashboard/auth";

import { AppRoute } from "./routes.ts";

import type { Role } from "@fleetfrog/protocol/domain/user";

const adminPath = /^\/(settings|fleet|cleanup)(\/|$)/u;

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

  if (route._tag === "Login") {
    const href = localPath(route.search.redirect);

    return AppRoute.parse(href).pipe((option) =>
      option._tag === "Some" && option.value._tag !== "Login" ? href : AppRoute.Repositories.href(),
    );
  }

  if (route._tag === "Groups" || route._tag === "History" || route._tag === "Projects") {
    return access === "admin" || access === "user" ? null : AppRoute.Repositories.href();
  }

  const path = AppRoute.printPath(route);

  if (access === "user" && adminPath.test(path)) {
    return AppRoute.Repositories.href();
  }

  if (route._tag === "Settings") {
    return AppRoute.Scanning.href();
  }

  if (route._tag === "Cleanup") {
    return AppRoute.Archive.href();
  }

  return null;
}
