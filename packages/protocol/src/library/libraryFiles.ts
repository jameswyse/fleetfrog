import { Schema } from "effect";

import { Count } from "../domain/count.ts";
import { nameKey } from "./libraryNames.ts";

export const maximumFiles = 1000;
const maximumPathBytes = 1000;
const maximumNameBytes = 255;

const bytes = (value: string) => new TextEncoder().encode(value).byteLength;

const isFileName = (name: string) =>
  name !== "" &&
  name !== "." &&
  name !== ".." &&
  bytes(name) <= maximumNameBytes &&
  !/[\p{Cc}\\]/u.test(name);

export const FilePath = Schema.String.check(
  Schema.makeFilter(
    (path) =>
      path.isWellFormed() && bytes(path) <= maximumPathBytes && path.split("/").every(isFileName),
    { expected: "a relative file path without . or .. segments" },
  ),
);

const ignoredByMacDisks = /[\u200c-\u200f\u202a-\u202e\u206a-\u206f\ufeff]/gu;
const gitFolderName = /^(?:\.git|git~1)[ .]*(?::|$)/iu;

export const isInGitFolder = (path: string) =>
  path.split("/").some((name) => gitFolderName.test(name.replace(ignoredByMacDisks, "")));

export const Checksum = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{64}$/u, { expected: "a lowercase SHA-256 checksum" }),
);

export const FileToSave = Schema.Struct({
  path: FilePath.check(
    Schema.makeFilter((path) => !isInGitFolder(path), { expected: "a path outside a .git folder" }),
  ),
  size: Count,
  sha256: Schema.optionalKey(Checksum),
});

function fitInOneFolder(files: ReadonlyArray<{ readonly path: string }>) {
  const paths = new Set(files.map(({ path }) => nameKey(path)));

  const folders = files.flatMap(({ path }) => {
    const names = nameKey(path).split("/");

    return names.slice(1).map((_, index) => names.slice(0, index + 1).join("/"));
  });

  return paths.size === files.length && !folders.some((folder) => paths.has(folder));
}

export const filesOf = <File extends Schema.Schema<{ readonly path: string }>>(file: File) =>
  Schema.NonEmptyArray(file).check(
    Schema.isMaxLength(maximumFiles),
    Schema.makeFilter(fitInOneFolder, {
      expected: "different paths that can sit in one folder, ignoring upper and lower case",
    }),
  );

export const FilesToSave = filesOf(FileToSave);

export const LibraryFile = Schema.Struct({
  path: Schema.String,
  size: Count,
  mediaType: Schema.String,
});
export type LibraryFile = typeof LibraryFile.Type;

const codeTypes = new Map([
  ["bash", "text/x-shellscript"],
  ["c", "text/x-c"],
  ["cc", "text/x-c++"],
  ["cpp", "text/x-c++"],
  ["cs", "text/x-csharp"],
  ["cts", "text/x-typescript"],
  ["diff", "text/x-diff"],
  ["go", "text/x-go"],
  ["h", "text/x-c"],
  ["hpp", "text/x-c++"],
  ["java", "text/x-java"],
  ["kt", "text/x-kotlin"],
  ["kts", "text/x-kotlin"],
  ["lua", "text/x-lua"],
  ["mts", "text/x-typescript"],
  ["patch", "text/x-diff"],
  ["php", "text/x-php"],
  ["pl", "text/x-perl"],
  ["py", "text/x-python"],
  ["rb", "text/x-ruby"],
  ["rs", "text/x-rust"],
  ["scss", "text/x-scss"],
  ["sh", "text/x-shellscript"],
  ["sql", "text/x-sql"],
  ["swift", "text/x-swift"],
  ["ts", "text/x-typescript"],
  ["tsx", "text/x-typescript"],
  ["zsh", "text/x-shellscript"],
]);

const codeNames = new Map([
  ["dockerfile", "text/x-dockerfile"],
  ["makefile", "text/x-makefile"],
]);

const mediaTypes = new Map([
  ...codeTypes,
  ["3mf", "model/3mf"],
  ["avif", "image/avif"],
  ["cjs", "text/javascript"],
  ["css", "text/css"],
  ["csv", "text/csv"],
  ["flac", "audio/flac"],
  ["docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
  ["gif", "image/gif"],
  ["glb", "model/gltf-binary"],
  ["gltf", "model/gltf+json"],
  ["htm", "text/html"],
  ["html", "text/html"],
  ["jpeg", "image/jpeg"],
  ["jpg", "image/jpeg"],
  ["js", "text/javascript"],
  ["json", "application/json"],
  ["jsx", "text/javascript"],
  ["log", "text/plain"],
  ["m4a", "audio/mp4"],
  ["m4v", "video/mp4"],
  ["markdown", "text/markdown"],
  ["md", "text/markdown"],
  ["mjs", "text/javascript"],
  ["mov", "video/quicktime"],
  ["mp3", "audio/mpeg"],
  ["mp4", "video/mp4"],
  ["obj", "model/obj"],
  ["oga", "audio/ogg"],
  ["ogg", "audio/ogg"],
  ["pdf", "application/pdf"],
  ["png", "image/png"],
  ["step", "model/step"],
  ["stl", "model/stl"],
  ["stp", "model/step"],
  ["svg", "image/svg+xml"],
  ["toml", "application/toml"],
  ["tsv", "text/tab-separated-values"],
  ["txt", "text/plain"],
  ["wav", "audio/wav"],
  ["webm", "video/webm"],
  ["webp", "image/webp"],
  ["xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  ["xml", "application/xml"],
  ["yaml", "application/yaml"],
  ["yml", "application/yaml"],
]);

export function mediaTypeOf(path: string) {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  const extension = /\.([^.]+)$/u.exec(name)?.[1] ?? "";

  return mediaTypes.get(extension) ?? codeNames.get(name) ?? "application/octet-stream";
}

const textTypes = new Set([
  "application/json",
  "application/toml",
  "application/xml",
  "application/yaml",
  "image/svg+xml",
]);

const sourceTypes = new Set([
  "text/css",
  "text/javascript",
  "image/svg+xml",
  ...codeTypes.values(),
  ...codeNames.values(),
]);

export const isText = (mediaType: string) =>
  mediaType.startsWith("text/") || textTypes.has(mediaType);

export const LibraryKind = Schema.Literals([
  "document",
  "tasks",
  "image",
  "gallery",
  "video",
  "model",
  "website",
  "file",
]);
export type LibraryKind = typeof LibraryKind.Type;

type Named = Pick<LibraryFile, "path" | "mediaType">;

const isImage = ({ mediaType }: Named) => mediaType.startsWith("image/");
const isVideo = ({ mediaType }: Named) => mediaType.startsWith("video/");
const isModel = ({ mediaType }: Named) => mediaType.startsWith("model/");
const isStep = ({ mediaType }: Named) => mediaType === "model/step";
const isWebPage = ({ mediaType }: Named) => mediaType === "text/html";
const isHomePage = ({ path }: Named) => /^index\.html?$/iu.test(path);

const isDocument = ({ mediaType }: Named) =>
  mediaType === "application/pdf" || (isText(mediaType) && !sourceTypes.has(mediaType));

export function kindOf(files: readonly Named[]): LibraryKind {
  if (files.some(isHomePage)) {
    return "website";
  }

  if (files.every(isImage)) {
    return files.length > 1 ? "gallery" : "image";
  }

  if (files.some(isModel)) {
    return "model";
  }

  if (files.some(isVideo)) {
    return "video";
  }

  return files.some(isDocument) ? "document" : "file";
}

const leads: Readonly<Record<LibraryKind, ReadonlyArray<(file: Named) => boolean>>> = {
  document: [isDocument],
  tasks: [({ mediaType }) => mediaType === "text/markdown", isDocument],
  image: [isImage],
  gallery: [isImage],
  video: [isVideo],
  model: [(file) => isModel(file) && !isStep(file), isModel],
  website: [isHomePage, isWebPage],
  file: [],
};

export function leadOf<File extends Named>(
  kind: LibraryKind,
  files: readonly [File, ...File[]],
): File {
  for (const suits of leads[kind]) {
    const file = files.find(suits);

    if (file) {
      return file;
    }
  }

  return files[0];
}
