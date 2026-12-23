import { isText, type LibraryFile } from "@fleetfrog/protocol/library/libraryFiles";

export type PreviewKind = "image" | "video" | "markdown" | "text" | "none";

const videoTypes = new Set(["video/mp4", "video/quicktime", "video/webm"]);

export function previewKind({ mediaType }: Pick<LibraryFile, "mediaType">): PreviewKind {
  if (mediaType.startsWith("image/")) {
    return "image";
  }

  if (videoTypes.has(mediaType)) {
    return "video";
  }

  if (mediaType === "text/markdown") {
    return "markdown";
  }

  return isText(mediaType) ? "text" : "none";
}
