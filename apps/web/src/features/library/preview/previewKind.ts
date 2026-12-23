import { isText, type LibraryFile } from "@fleetfrog/protocol/library/libraryFiles";

export type PreviewKind = "image" | "video" | "pdf" | "model" | "markdown" | "text" | "none";

const videoTypes = new Set(["video/mp4", "video/quicktime", "video/webm"]);

export function previewKind({ mediaType }: Pick<LibraryFile, "mediaType">): PreviewKind {
  if (mediaType.startsWith("image/")) {
    return "image";
  }

  if (videoTypes.has(mediaType)) {
    return "video";
  }

  if (mediaType === "application/pdf") {
    return "pdf";
  }

  if (mediaType === "model/stl" || mediaType === "model/3mf") {
    return "model";
  }

  if (mediaType === "text/markdown") {
    return "markdown";
  }

  return isText(mediaType) ? "text" : "none";
}
