import { Effect, Layer, Option, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";

import { CurrentCaller } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { ImageMediaType } from "@fleetfrog/protocol/domain/uploadedImage";
import { FilePath, isText, mediaTypeOf } from "@fleetfrog/protocol/library/libraryFiles";
import {
  LibraryFileUnexpected,
  libraryFilesPath,
  libraryPreviewsPath,
  LibrarySaveProgress,
  LibraryTarget,
  LibraryUploadError,
  libraryUploadsPath,
} from "@fleetfrog/protocol/library/libraryItem";

import { authenticate } from "../client/clientAuthenticationLive.ts";
import { byteRange } from "../http/byteRange.ts";
import { httpStorage } from "../persistence/storageFailure.ts";
import { requireLibrary } from "./installedLibrary.ts";
import { libraryReader, openItems, transaction } from "./libraryAccess.ts";
import { LibraryStorage } from "./libraryStorage.ts";
import { receiveFile } from "./saveToLibrary.ts";

const safeHeaders = {
  "content-security-policy":
    "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; sandbox",
  "cross-origin-resource-policy": "same-origin",
  "x-content-type-options": "nosniff",
};

const privately = "private, no-cache, no-transform";

const databaseUnavailable = HttpServerResponse.text(
  "The hub couldn't access its data. Try again.",
  { status: 503 },
);

const notFound = HttpServerResponse.text("No such file.", { status: 404 });

const shownInBrowser = (mediaType: string) =>
  /^(?:image|video)\//u.test(mediaType) || mediaType === "application/pdf";

function delivery(path: string, download: boolean) {
  const mediaType = mediaTypeOf(path);

  if (shownInBrowser(mediaType)) {
    return { contentType: mediaType, attached: download };
  }

  return isText(mediaType)
    ? { contentType: "text/plain; charset=utf-8", attached: download }
    : { contentType: "application/octet-stream", attached: true };
}

function disposition(path: string, attached: boolean) {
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

const VersionNumber = Schema.FiniteFromString.check(
  Schema.isInt(),
  Schema.isBetween({ minimum: 1, maximum: 2 ** 31 - 1 }),
);

const decodeVersionAddress = Schema.decodeUnknownOption(
  Schema.Struct({ item: LibraryTarget.fields.item, version: VersionNumber }),
);

const decodePath = Schema.decodeUnknownOption(FilePath);

const decodeFile = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      item: Schema.String,
      folder: Schema.String,
      path: Schema.String,
      size: Schema.Finite,
      sha256: Schema.String,
    }),
  ),
);

const decodePreview = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({ mediaType: ImageMediaType, data: Schema.Uint8Array, save: Schema.String }),
  ),
);

const openVersion = Effect.fnUntraced(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const address = decodeVersionAddress(yield* HttpRouter.params);

  if (Option.isNone(address)) {
    return null;
  }

  const { item, version } = address.value;
  const sql = yield* SqlClient.SqlClient;
  const caller = yield* authenticate(request.headers);
  const reader = yield* libraryReader.pipe(Effect.provideService(CurrentCaller, caller));

  return sql`library_versions v join library_items i on i.id=v.item_id
    and ${openItems(sql, reader)} ${reader.trash ? sql`` : sql`and i.trashed_at is null`}
    and i.id=${item} and v.number=${version} and v.trashed_at is null`;
});

const findFile = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const path = decodePath((yield* HttpRouter.params)["*"]);
  const version = yield* openVersion();

  if (version === null || Option.isNone(path)) {
    return undefined;
  }

  const [file] = yield* sql`select v.item_id as item,v.folder,f.path,f.size::float8 as size,f.sha256
    from ${version} join library_files f on f.save_id=v.save_id and f.path=${path.value}`.pipe(
    Effect.flatMap(decodeFile),
  );

  return file;
}).pipe(transaction);

const serveFile = Effect.gen(function* () {
  const file = yield* findFile;

  if (!file) {
    return notFound;
  }

  const request = yield* HttpServerRequest.HttpServerRequest;
  const search = yield* HttpServerRequest.ParsedSearchParams;
  const { headers } = request;
  const { size, sha256, path } = file;
  const { contentType, attached } = delivery(path, "download" in search);
  const etag = `"${sha256}"`;

  const described = {
    "accept-ranges": "bytes",
    "cache-control": privately,
    "content-disposition": disposition(path, attached),
    etag,
  };

  if (alreadyHas(request, etag)) {
    return HttpServerResponse.empty({ status: 304, headers: described });
  }

  const usesRange = headers["if-range"] === undefined || headers["if-range"] === etag;
  const range = usesRange && headers.range ? byteRange(headers.range, size) : null;

  if (range === "unsatisfiable") {
    return HttpServerResponse.empty({
      status: 416,
      headers: { ...described, "content-range": `bytes */${size}` },
    });
  }

  const storage = yield* LibraryStorage;
  const { start, length } = range ?? { start: 0, length: size };
  const content = yield* storage.read(file, { start, length });

  if (content === null) {
    yield* requireLibrary;

    return notFound;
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

const servePreview = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const version = yield* openVersion();

  if (version === null) {
    return notFound;
  }

  const [preview] = yield* sql`select p.media_type as "mediaType",p.data,p.save_id as save
    from ${version} join library_previews p on p.save_id=v.save_id`.pipe(
    Effect.flatMap(decodePreview),
  );

  if (!preview) {
    return notFound;
  }

  const etag = `"${preview.save}"`;
  const headers = { "cache-control": privately, etag };

  return alreadyHas(yield* HttpServerRequest.HttpServerRequest, etag)
    ? HttpServerResponse.empty({ status: 304, headers })
    : HttpServerResponse.uint8Array(preview.data, { contentType: preview.mediaType, headers });
}).pipe(transaction);

const answerReader = <E, R>(response: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>) =>
  response.pipe(
    Effect.catchTags({
      Denied: () => Effect.succeed(HttpServerResponse.text("Sign in first.", { status: 401 })),
      LibraryUnavailable: () =>
        Effect.succeed(
          HttpServerResponse.text("The Library's files aren't available.", { status: 503 }),
        ),
      StorageUnavailable: () => Effect.succeed(databaseUnavailable),
    }),
    httpStorage,
    Effect.map(HttpServerResponse.setHeaders(safeHeaders)),
  );

const uploadStatus: Readonly<Record<LibraryUploadError["_tag"], number>> = {
  LibraryFileUnexpected: 404,
  LibraryFull: 507,
  LibraryItemMissing: 404,
  LibraryUnavailable: 503,
  LibraryUploadClosed: 410,
  LibraryUploadDamaged: 422,
  LibraryVersionOutOfDate: 409,
};

const encodeProgress = HttpServerResponse.schemaJson(LibrarySaveProgress);
const encodeUploadError = HttpServerResponse.schemaJson(LibraryUploadError);

const refuseUpload = (error: LibraryUploadError) =>
  encodeUploadError(error, { status: uploadStatus[error._tag] });

const receiveUpload = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const { token, "*": name } = yield* HttpRouter.params;
  const path = decodePath(name);

  if (token === undefined || Option.isNone(path)) {
    return yield* refuseUpload(new LibraryFileUnexpected());
  }

  return yield* receiveFile({ token, path: path.value }, request.stream).pipe(
    Effect.flatMap(encodeProgress),
    Effect.catchTags({
      LibraryFileUnexpected: refuseUpload,
      LibraryFull: refuseUpload,
      LibraryItemMissing: refuseUpload,
      LibraryUnavailable: refuseUpload,
      LibraryUploadClosed: refuseUpload,
      LibraryUploadDamaged: refuseUpload,
      LibraryVersionOutOfDate: refuseUpload,
      HttpServerError: () => Effect.succeed(HttpServerResponse.empty({ status: 400 })),
    }),
  );
});

export const LibraryRoutes = Layer.mergeAll(
  HttpRouter.add("GET", `${libraryFilesPath}/:item/:version/*`, answerReader(serveFile)),
  HttpRouter.add("GET", `${libraryPreviewsPath}/:item/:version`, answerReader(servePreview)),
  HttpRouter.add(
    "PUT",
    `${libraryUploadsPath}/:token/*`,
    receiveUpload.pipe(
      Effect.catchTag("StorageUnavailable", () => Effect.succeed(databaseUnavailable)),
      httpStorage,
      Effect.map(HttpServerResponse.setHeader("cache-control", "no-store")),
    ),
    { redactedParams: ["token"] },
  ),
);
