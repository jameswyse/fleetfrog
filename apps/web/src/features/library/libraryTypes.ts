import { Schema } from "effect";
import {
  AppWindow,
  Box,
  File,
  FileText,
  Film,
  Image,
  Images,
  ListChecks,
  type IconNode,
} from "lucide";

import type { LibraryKind } from "@fleetfrog/protocol/library/libraryFiles";

export const LibraryType = Schema.Literals([
  "documents",
  "tasks",
  "images",
  "video",
  "models",
  "websites",
  "files",
]);
export type LibraryType = typeof LibraryType.Type;

export const typeNames = {
  documents: "Documents",
  tasks: "Task lists",
  images: "Images",
  video: "Video",
  models: "3D models",
  websites: "Websites",
  files: "Other files",
} satisfies Record<LibraryType, string>;

export const kinds: Record<
  LibraryKind,
  { readonly type: LibraryType; readonly name: string; readonly icon: IconNode }
> = {
  document: { type: "documents", name: "Document", icon: FileText },
  tasks: { type: "tasks", name: "Task list", icon: ListChecks },
  image: { type: "images", name: "Image", icon: Image },
  gallery: { type: "images", name: "Gallery", icon: Images },
  video: { type: "video", name: "Video", icon: Film },
  model: { type: "models", name: "3D model", icon: Box },
  website: { type: "websites", name: "Website", icon: AppWindow },
  file: { type: "files", name: "File", icon: File },
};
