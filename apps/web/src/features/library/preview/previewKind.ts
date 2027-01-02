import { isText, type LibraryFile } from "@fleetfrog/protocol/library/libraryFiles";
import { largestPage } from "@fleetfrog/protocol/library/savedPage";

import type { ModelFormat } from "./model/readModel.ts";
import type { PreviewPlace } from "./previewPlace.ts";

export type PreviewKind =
  | "audio"
  | "image"
  | "video"
  | "pdf"
  | "model"
  | "page"
  | "markdown"
  | "table"
  | "workbook"
  | "word"
  | "text"
  | "none";

const videoTypes = new Set(["video/mp4", "video/quicktime", "video/webm"]);
const tableTypes = new Set(["text/csv", "text/tab-separated-values"]);

const modelFormats = new Map<string, ModelFormat>([
  ["model/stl", "stl"],
  ["model/3mf", "3mf"],
  ["model/obj", "obj"],
  ["model/gltf-binary", "glb"],
  ["model/gltf+json", "gltf"],
]);

export const modelFormat = (mediaType: string) => modelFormats.get(mediaType);

const officeKinds = new Map<string, PreviewKind>([
  ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "workbook"],
  ["application/vnd.openxmlformats-officedocument.wordprocessingml.document", "word"],
]);

export function previewKind(
  { mediaType, size }: Pick<LibraryFile, "mediaType" | "size">,
  place: typeof PreviewPlace.Type = "dashboard",
): PreviewKind {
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

  if (modelFormat(mediaType) !== undefined) {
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

  if (isText(mediaType)) {
    return "text";
  }

  return (place === "dashboard" ? officeKinds.get(mediaType) : undefined) ?? "none";
}
