import type { AppRoute } from "#/app/routes.ts";

type AuditLogRoute = Extract<AppRoute, { _tag: "AuditLog" }>;

export const noFilters = {
  kinds: undefined,
  people: undefined,
  machines: undefined,
  repositories: undefined,
  outcomes: undefined,
  before: undefined,
} satisfies { readonly [Name in keyof Omit<AuditLogRoute["search"], "batch">]-?: undefined };

export function chosenFilters({
  kinds = [],
  people = [],
  machines = [],
  repositories = [],
  outcomes = [],
}: AuditLogRoute["search"]) {
  return {
    kinds,
    userIds: people,
    machineIds: machines,
    repositoryKeys: repositories,
    outcomes,
  };
}

export function isFiltered(search: AuditLogRoute["search"]) {
  return Object.values(chosenFilters(search)).some((chosen) => chosen.length > 0);
}
