import { icons, type IconNode } from "lucide";

import { lucideNames } from "@fleetfrog/protocol/domain/iconCatalogue";

const library: ReadonlyMap<string, IconNode> = new Map(
  Object.entries(icons).map(([name, node]) => [name.toLowerCase(), node]),
);

export const iconNames = lucideNames(Object.keys(icons));

export function namedIcon(name: string) {
  return library.get(name.replaceAll("-", ""));
}
