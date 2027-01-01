import { Archive, Trash2 } from "lucide";

import { AppRoute } from "#/app/routes.ts";

export function filledShelves({
  archived,
  trashed,
}: {
  readonly archived: number;
  readonly trashed: number;
}) {
  return [
    { name: "Archive", href: AppRoute.Archive.href(), icon: Archive, count: archived },
    { name: "Trash", href: AppRoute.RepositoryTrash.href(), icon: Trash2, count: trashed },
  ].filter(({ count }) => count > 0);
}
