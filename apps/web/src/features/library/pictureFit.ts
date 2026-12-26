import type { LibraryFile } from "@fleetfrog/protocol/library/libraryFiles";

export const pictureFrame = "grid grid-cols-1 grid-rows-1 place-items-center overflow-hidden";

const pictureEdge =
  "drop-shadow-[0_0_1px_oklch(0_0_0/0.6)] dark:drop-shadow-[0_0_1px_oklch(1_0_0/0.9)]";

export const pictureFit = ({ mediaType }: Pick<LibraryFile, "mediaType">) =>
  `size-full ${mediaType === "image/svg+xml" ? "object-contain" : "object-scale-down"} ${pictureEdge}`;
