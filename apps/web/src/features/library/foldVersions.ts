import { Array as Arr } from "effect";

import type { LibraryItem } from "@fleetfrog/protocol/library/libraryItem";

type ItemVersion = LibraryItem["versions"][number];
export type VersionFold = readonly [ItemVersion, ...ItemVersion[]];

const closeTogether = 10 * 60 * 1000;

export function foldVersions({
  versions,
  decisions,
}: Pick<LibraryItem, "versions" | "decisions">): ReadonlyArray<VersionFold> {
  const decided = new Set(decisions.map(({ version }) => version));

  return Arr.chop(
    Arr.map(versions, (version) => version).toSorted((left, right) => right.version - left.version),
    ([newest, ...older]) => {
      let previous = newest;

      const [folded, rest] = Arr.span(older, (version) => {
        const joins =
          version.savedBy === newest.savedBy &&
          version.results.length === 0 &&
          !decided.has(version.version) &&
          Date.parse(previous.savedAt) - Date.parse(version.savedAt) <= closeTogether;

        previous = version;

        return joins;
      });

      return [[newest, ...folded], rest];
    },
  );
}
