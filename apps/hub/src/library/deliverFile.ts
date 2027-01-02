import { hash } from "node:crypto";

import { Effect, Schema } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";

import { ImageMediaType } from "@fleetfrog/protocol/domain/uploadedImage";
import { isText, mediaTypeOf } from "@fleetfrog/protocol/library/libraryFiles";

import { byteRange } from "../http/byteRange.ts";
import { hasPreview } from "./openLibrary.ts";
import { openVersion, readStored } from "./versionFiles.ts";

import type { LibraryVersion } from "@fleetfrog/protocol/library/libraryItem";

import type { LibraryReader } from "./libraryAccess.ts";
import type { VersionFile } from "./versionFiles.ts";

export const safeFileHeaders = {
  "content-security-policy":
    "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; sandbox",
  "cross-origin-resource-policy": "same-origin",
  "x-content-type-options": "nosniff",
};

export const privately = "private, no-cache, no-transform";

export const fileNotFound = HttpServerResponse.text("No such file.", { status: 404 });

interface Delivery {
  readonly contentType: string;
  readonly attached: boolean;
}

export function servedType(path: string) {
  const mediaType = mediaTypeOf(path);

  return isText(mediaType) ? `${mediaType}; charset=utf-8` : mediaType;
}

const shownInBrowser = (mediaType: string) =>
  /^(?:audio|image|video)\//u.test(mediaType) || mediaType === "application/pdf";

export const opensByLink = (mediaType: string) =>
  mediaType !== "image/svg+xml" && (isText(mediaType) || mediaType.startsWith("image/"));

export function delivery(path: string, download: boolean): Delivery {
  const mediaType = mediaTypeOf(path);

  if (shownInBrowser(mediaType)) {
    return { contentType: mediaType, attached: download };
  }

  return isText(mediaType)
    ? { contentType: "text/plain; charset=utf-8", attached: download }
    : { contentType: "application/octet-stream", attached: true };
}

export function disposition(path: string, attached: boolean) {
  const name = path.split("/").at(-1) ?? path;
  const plain = name.replace(/[^\w .()-]/gu, "_");

  const encoded = encodeURIComponent(name).replace(
    /['()*]/gu,
    (character) => `%${character.codePointAt(0)?.toString(16).toUpperCase()}`,
  );

  return `${attached ? "attachment" : "inline"}; filename="${plain}"; filename*=UTF-8''${encoded}`;
}

const alreadyHas = (request: HttpServerRequest.HttpServerRequest, etag: string) =>
  request.headers["if-none-match"]
    ?.split(",")
    .some((tag) => tag.trim().replace(/^W\//u, "") === etag) ?? false;

export const sendFile = Effect.fnUntraced(function* (
  file: VersionFile,
  { contentType, attached }: Delivery,
  {
    includeFilename = true,
    verifyStored = false,
  }: {
    readonly includeFilename?: boolean;
    readonly verifyStored?: boolean;
  } = {},
) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const { headers } = request;
  const { size, sha256, path } = file;
  const etag = `"${sha256}"`;

  const described = {
    "accept-ranges": "bytes",
    "cache-control": privately,
    "content-disposition": includeFilename
      ? disposition(path, attached)
      : attached
        ? "attachment"
        : "inline",
    etag,
  };

  const unchanged = alreadyHas(request, etag);

  const usesRange =
    !unchanged && (headers["if-range"] === undefined || headers["if-range"] === etag);

  const range = usesRange && headers.range ? byteRange(headers.range, size) : null;

  if (verifyStored && (unchanged || range === "unsatisfiable")) {
    const stored = yield* readStored(file, { start: 0, length: 0 }).pipe(Effect.scoped);

    if (stored === null) {
      return fileNotFound;
    }
  }

  if (unchanged) {
    return HttpServerResponse.empty({ status: 304, headers: described });
  }

  if (range === "unsatisfiable") {
    return HttpServerResponse.empty({
      status: 416,
      headers: { ...described, "content-range": `bytes */${size}` },
    });
  }

  const { start, length } = range ?? { start: 0, length: size };
  const content = yield* readStored(file, { start, length });

  if (content === null) {
    return fileNotFound;
  }

  return HttpServerResponse.stream(content, {
    status: range ? 206 : 200,
    contentType,
    contentLength: length,
    headers: {
      ...described,
      ...(range && { "content-range": `bytes ${start}-${start + length - 1}/${size}` }),
    },
  });
});

const decodePreview = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({ mediaType: ImageMediaType, data: Schema.Uint8Array, version: Schema.String }),
  ),
);

export const sendPreview = Effect.fnUntraced(function* (
  reader: LibraryReader,
  version: LibraryVersion,
) {
  const sql = yield* SqlClient.SqlClient;

  const [preview] = yield* sql`${openVersion(sql, reader, version)}
    select p.media_type as "mediaType",p.data,o.id as version
    from opened o join library_previews p on p.version_id=o.id
    where ${hasPreview(sql, reader, sql`o.id`)}`.pipe(Effect.flatMap(decodePreview));

  if (!preview) {
    return fileNotFound;
  }

  const etag = `"${preview.version}"`;
  const headers = { "cache-control": privately, etag };

  return alreadyHas(yield* HttpServerRequest.HttpServerRequest, etag)
    ? HttpServerResponse.empty({ status: 304, headers })
    : HttpServerResponse.uint8Array(preview.data, { contentType: preview.mediaType, headers });
});

export const sendPicture = Effect.fnUntraced(function* (
  data: Uint8Array,
  contentType: ImageMediaType = "image/png",
) {
  const etag = `"${hash("sha256", data)}"`;
  const headers = { "cache-control": privately, etag };

  return alreadyHas(yield* HttpServerRequest.HttpServerRequest, etag)
    ? HttpServerResponse.empty({ status: 304, headers })
    : HttpServerResponse.uint8Array(data, { contentType, headers });
});
