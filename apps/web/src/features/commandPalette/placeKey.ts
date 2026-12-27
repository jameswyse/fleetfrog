import { AppRoute } from "#/app/routes.ts";

export function placeKey(route: AppRoute) {
  if (route._tag === "LibraryVersion") {
    return AppRoute.LibraryItem.href({ params: { item: route.params.item } });
  }

  if (route._tag === "Fleet" && route.search.compare) {
    return AppRoute.Fleet.href({ search: { compare: true } });
  }

  if (
    route._tag === "PullRequests" ||
    route._tag === "LocalWork" ||
    route._tag === "CleanUp" ||
    (route._tag === "RepositoryGrid" && route.search.repo === undefined)
  ) {
    return AppRoute.Repositories.href();
  }

  return (route._tag === "Repositories" || route._tag === "RepositoryGrid") &&
    route.search.repo !== undefined
    ? AppRoute.Repositories.href({ search: { repo: route.search.repo } })
    : AppRoute.printPath(route);
}
