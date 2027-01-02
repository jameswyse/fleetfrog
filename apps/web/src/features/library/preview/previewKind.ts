import { isText, type LibraryFile } from "@fleetfrog/protocol/library/libraryFiles";
import { largestPage } from "@fleetfrog/protocol/library/savedPage";

export type PreviewKind =
  | "audio"
  | "image"
  | "video"
  | "pdf"
  | "model"
  | "page"
  | "markdown"
  | "table"
  | "text"
  | "none";

const videoTypes = new Set(["video/mp4", "video/quicktime", "video/webm"]);
const tableTypes = new Set(["text/csv", "text/tab-separated-values"]);

export function previewKind({
  mediaType,
  size,
}: Pick<LibraryFile, "mediaType" | "size">): PreviewKind {
  if (mediaType.startsWith("image/")) {
    return "image";
  }

  if (videoTypes.has(mediaType)) {
    return "video";
  }

  if (mediaType.startsWith("audio/")) {
    return "audio";
  }

  if (mediaType === "application/pdf") {
    return "pdf";
  }

  if (mediaType === "model/stl" || mediaType === "model/3mf") {
    return "model";
  }

  if (mediaType === "text/html" && size > 0 && size <= largestPage) {
    return "page";
  }

  if (mediaType === "text/markdown") {
    return "markdown";
  }

  if (tableTypes.has(mediaType)) {
    return "table";
  }

  return isText(mediaType) ? "text" : "none";
}
