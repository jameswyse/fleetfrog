import type { LibraryView } from "@fleetfrog/protocol/domain/preferences";

export const listFrame = ({ layout }: LibraryView) =>
  layout === "grid" ? "" : "overflow-clip rounded-xl border border-line bg-surface";

export const listLayout = ({ layout, smallTiles }: LibraryView) =>
  layout === "grid"
    ? smallTiles
      ? "grid grid-cols-[repeat(auto-fill,minmax(min(10rem,100%),1fr))] gap-3"
      : "grid grid-cols-[repeat(auto-fill,minmax(min(15.5rem,100%),1fr))] gap-4"
    : "";
