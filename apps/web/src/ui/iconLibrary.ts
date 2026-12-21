import { icons, type IconNode } from "lucide";

const library: ReadonlyMap<string, IconNode> = new Map(
  Object.entries(icons).map(([name, node]) => [name.toLowerCase(), node]),
);

export const iconNames = [
  ...Object.keys(icons).map((name) =>
    name
      .replaceAll(/([A-Z]|(?<!x)\d+)/gu, "-$1")
      .slice(1)
      .toLowerCase(),
  ),
  "arrow-down-0-1",
  "arrow-down-1-0",
  "arrow-up-0-1",
  "arrow-up-1-0",
];

export function namedIcon(name: string) {
  return library.get(name.replaceAll("-", ""));
}
