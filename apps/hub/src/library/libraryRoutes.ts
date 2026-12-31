import { Effect, Layer, Option, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";

import { CurrentCaller } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { ImageMediaType } from "@fleetfrog/protocol/domain/uploadedImage";
import { LibrarySaving, LibraryUploadError } from "@fleetfrog/protocol/library/libraryChanges";
import { FilePath, isText, mediaTypeOf } from "@fleetfrog/protocol/library/libraryFiles";
import {
  LibraryFileUnexpected,
  libraryFilesPath,
  libraryPreviewsPath,
  LibrarySaveProgress,
  libraryUploadsPath,
  LibraryVersion,
} from "@fleetfrog/protocol/library/libraryItem";
import { largestPage } from "@fleetfrog/protocol/library/savedPage";

import { authenticate } from "../client/clientAuthenticationLive.ts";
import { byteRange } from "../http/byteRange.ts";
import { httpStorage } from "../persistence/storageFailure.ts";
import { transaction } from "../persistence/transaction.ts";
import { findFolderFiles } from "./folderZip.ts";
import { requireLibrary } from "./installedLibrary.ts";
import { libraryReader } from "./libraryAccess.ts";
import { downloadRoute, openDownload } from "./libraryDownloads.ts";
import { receiveFile, uploadOffset } from "./libraryUploads.ts";
import { hasPreview } from "./openLibrary.ts";
import {
  callerHoldsPage,
  describeSavedPage,
  isShownInFrame,
  openSavedPage,
  renderSavedPage,
  savedPageRoute,
  type PageHolder,
} from "./savedPages.ts";
import {
  findFile,
  openVersion,
  readStored,
  VersionAddress,
  type VersionFile,
} from "./versionFiles.ts";
import { findVersionFiles, zipFiles } from "./versionZip.ts";

import type { LibraryReader } from "./libraryAccess.ts";

const safeHeaders = {
  "content-security-policy":
    "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; sandbox",
  "cross-origin-resource-policy": "same-origin",
  "x-content-type-options": "nosniff",
};

const anyPageCanRead = {
  "access-control-allow-origin": "*",
  "access-control-expose-headers": "accept-ranges, content-range",
  "cross-origin-resource-policy": "cross-origin",
};

const shownInAnyFrame = {
  ...anyPageCanRead,
  "referrer-policy": "no-referrer",
  "x-dns-prefetch-control": "off",
  "x-frame-options": "ALLOWALL",
};

const ownPolicy = ({ headers }: HttpServerResponse.HttpServerResponse) =>
  headers["content-security-policy"] === undefined
    ? {}
    : { "content-security-policy": headers["content-security-policy"] };

const privately = "private, no-cache, no-transform";

const notFound = HttpServerResponse.text("No such file.", { status: 404 });

const downloadNotFound = HttpServerResponse.text(
  "No such file, or this address has expired. Ask for a new download address.",
  { status: 404 },
);

const pageNotFound = HttpServerResponse.text(
  "No such file, or this page has been open for a while. Open it again from the Library.",
  { status: 404 },
);

interface Delivery {
  readonly contentType: string;
  readonly attached: boolean;
}

const isPage = ({ path }: { readonly path: string }) => mediaTypeOf(path) === "text/html";

function servedType(path: string) {
  const mediaType = mediaTypeOf(path);

  return isText(mediaType) ? `${mediaType}; charset=utf-8` : mediaType;
}

const shownInBrowser = (mediaType: string) =>
  /^(?:image|video)\//u.test(mediaType) || mediaType === "application/pdf";

const opensByLink = (mediaType: string) =>
  mediaType !== "image/svg+xml" && (isText(mediaType) || mediaType.startsWith("image/"));

function delivery(path: string, download: boolean): Delivery {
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

const decodeVersionAddress = Schema.decodeUnknownOption(VersionAddress);
const decodeItem = Schema.decodeUnknownOption(LibraryVersion.fields.item);

const decodeUploadPath = Schema.decodeUnknownOption(FilePath);
const decodePath = Schema.decodeUnknownOption(Schema.String);

const decodePreview = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({ mediaType: ImageMediaType, data: Schema.Uint8Array, version: Schema.String }),
  ),
);

const requestedVersion = Effect.gen(function* () {
  const { headers } = yield* HttpServerRequest.HttpServerRequest;
  const address = decodeVersionAddress(yield* HttpRouter.params);

  if (Option.isNone(address)) {
    return null;
  }

  const caller = yield* authenticate(headers);
  const reader = yield* libraryReader.pipe(Effect.provideService(CurrentCaller, caller));

  return { reader, version: address.value, holder: yield* callerHoldsPage(caller) };
});

const downloadedVersion = HttpRouter.params.pipe(Effect.flatMap(openDownload));

const pageVersion = HttpRouter.params.pipe(Effect.flatMap(openSavedPage));

const requestedFile = <Found extends { reader: LibraryReader; version: LibraryVersion }, E, R>(
  opened: Effect.Effect<Found | null, E, R>,
) =>
  Effect.gen(function* () {
    const path = decodePath((yield* HttpRouter.params)["*"]);
    const found = yield* opened;

    if (found === null || Option.isNone(path)) {
      return null;
    }

    const file = yield* findFile(found.reader, found.version, path.value);

    return file ? { ...found, file } : null;
  }).pipe(transaction);

const sendFile = Effect.fnUntraced(function* (
  file: VersionFile,
  { contentType, attached }: Delivery,
) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const { headers } = request;
  const { size, sha256, path } = file;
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

  const { start, length } = range ?? { start: 0, length: size };
  const content = yield* readStored(file, { start, length });

  if (content === null) {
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

interface RequestedPage {
  readonly file: VersionFile;
  readonly version: LibraryVersion;
  readonly holder: PageHolder;
}

const describePage = ({ file, version, holder }: RequestedPage) =>
  file.size > largestPage || !isPage(file)
    ? Effect.succeed(notFound)
    : describeSavedPage(file, version, holder).pipe(
        Effect.map(HttpServerResponse.setHeader("cache-control", "no-store")),
      );

const serveFile = Effect.gen(function* () {
  const requested = yield* requestedFile(requestedVersion);
  const search = yield* HttpServerRequest.ParsedSearchParams;

  if (requested === null) {
    return notFound;
  }

  return yield* "page" in search
    ? describePage(requested)
    : sendFile(requested.file, delivery(requested.file.path, "download" in search));
});

const requestedZip = Effect.gen(function* () {
  const params = yield* HttpRouter.params;

  if (params.version === "latest") {
    const item = decodeItem(params.item);

    if (Option.isNone(item)) {
      return null;
    }

    const { headers } = yield* HttpServerRequest.HttpServerRequest;
    const caller = yield* authenticate(headers);
    const reader = yield* libraryReader.pipe(Effect.provideService(CurrentCaller, caller));

    return yield* findFolderFiles(reader, item.value);
  }

  const found = yield* requestedVersion;

  return found && (yield* findVersionFiles(found.reader, found.version));
});

const serveZip = Effect.gen(function* () {
  const zip = yield* requestedZip;

  if (zip === null) {
    return notFound;
  }

  const missing = zip.files.find((file) => file.missing || file.copies.length === 0);

  if (missing) {
    return HttpServerResponse.text(
      `Couldn't download this folder. The file "${missing.segments.join("/")}" is unavailable.`,
      {
        status: 404,
      },
    );
  }

  yield* requireLibrary;

  return HttpServerResponse.stream(yield* zipFiles(zip), {
    contentType: "application/zip",
    headers: {
      "cache-control": privately,
      "content-disposition": disposition(`${zip.folder}.zip`, true),
    },
  });
});

const serveDownload = Effect.gen(function* () {
  const requested = yield* requestedFile(downloadedVersion);

  if (requested === null) {
    return downloadNotFound;
  }

  return yield* "page" in (yield* HttpServerRequest.ParsedSearchParams)
    ? describePage(requested)
    : sendFile(requested.file, delivery(requested.file.path, true));
});

const servePage = Effect.gen(function* () {
  const requested = yield* requestedFile(pageVersion);

  if (requested === null) {
    return pageNotFound;
  }

  const { file, version, holder } = requested;
  const inFrame = isShownInFrame(yield* HttpServerRequest.HttpServerRequest);

  if (!isPage(file)) {
    return yield* sendFile(
      file,
      inFrame && opensByLink(mediaTypeOf(file.path))
        ? delivery(file.path, false)
        : { contentType: servedType(file.path), attached: true },
    );
  }

  return yield* inFrame && file.size <= largestPage
    ? renderSavedPage(file, version, holder)
    : sendFile(file, delivery(file.path, false));
});

const servePreview = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const found = yield* requestedVersion;

  if (found === null) {
    return notFound;
  }

  const [preview] = yield* sql`${openVersion(sql, found.reader, found.version)}
    select p.media_type as "mediaType",p.data,o.id as version
    from opened o join library_previews p on p.version_id=o.id
    where ${hasPreview(sql, found.reader, sql`o.id`)}`.pipe(Effect.flatMap(decodePreview));

  if (!preview) {
    return notFound;
  }

  const etag = `"${preview.version}"`;
  const headers = { "cache-control": privately, etag };

  return alreadyHas(yield* HttpServerRequest.HttpServerRequest, etag)
    ? HttpServerResponse.empty({ status: 304, headers })
    : HttpServerResponse.uint8Array(preview.data, { contentType: preview.mediaType, headers });
}).pipe(transaction);

const answerReader = <E, R>(response: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>) =>
  response.pipe(
    Effect.catchTags({
      LibraryFileMissing: () => Effect.succeed(notFound),
      Denied: () => Effect.succeed(HttpServerResponse.text("Sign in first.", { status: 401 })),
      LibraryUnavailable: () =>
        Effect.succeed(
          HttpServerResponse.text("The Library's files aren't available.", { status: 503 }),
        ),
    }),
    httpStorage,
    Effect.map((answer) =>
      HttpServerResponse.setHeaders(answer, { ...safeHeaders, ...ownPolicy(answer) }),
    ),
  );

const uploadStatus: Readonly<Record<LibraryUploadError["_tag"], number>> = {
  LibraryFileUnexpected: 404,
  LibraryFull: 507,
  LibraryItemMissing: 404,
  LibraryRefused: 409,
  LibraryUnavailable: 503,
  LibraryUploadClosed: 410,
  LibraryUploadDamaged: 422,
  LibraryVersionOutOfDate: 409,
};

const encodeProgress = HttpServerResponse.schemaJson(
  Schema.Union([LibrarySaveProgress, LibrarySaving]),
);

const encodeUploadError = HttpServerResponse.schemaJson(LibraryUploadError);

const refuseUpload = (error: LibraryUploadError) =>
  encodeUploadError(error, { status: uploadStatus[error._tag] });

const receiveUpload = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const { token, "*": name } = yield* HttpRouter.params;
  const path = decodeUploadPath(name);

  if (token === undefined || Option.isNone(path)) {
    return yield* refuseUpload(new LibraryFileUnexpected());
  }

  if (request.method === "GET") {
    return notFound;
  }

  if (request.method === "HEAD") {
    return yield* uploadOffset(token, path.value).pipe(
      Effect.map((offset) =>
        HttpServerResponse.empty({ status: 200, headers: { "Upload-Offset": String(offset) } }),
      ),
      Effect.catchTags({
        LibraryFileUnexpected: () => Effect.succeed(notFound),
        LibraryItemMissing: () => Effect.succeed(notFound),
        LibraryUploadClosed: () => Effect.succeed(notFound),
        LibraryUnavailable: () => Effect.succeed(HttpServerResponse.empty({ status: 503 })),
      }),
    );
  }

  const raw = request.headers["upload-offset"] ?? "0";
  const offset = Number(raw);

  if (!/^\d+$/u.test(raw) || !Number.isSafeInteger(offset)) {
    return HttpServerResponse.empty({ status: 412 });
  }

  const prefix = request.headers["upload-prefix-sha256"];

  return yield* receiveFile(
    { token, path: path.value, offset, ...(prefix && { prefix }) },
    request.stream,
  ).pipe(
    Effect.flatMap(encodeProgress),
    Effect.catchTags({
      LibraryFileUnexpected: refuseUpload,
      LibraryFull: refuseUpload,
      LibraryItemMissing: refuseUpload,
      LibraryRefused: refuseUpload,
      LibraryUnavailable: refuseUpload,
      LibraryUploadClosed: refuseUpload,
      LibraryUploadDamaged: (error) =>
        offset > 0
          ? Effect.succeed(HttpServerResponse.empty({ status: 412 }))
          : refuseUpload(error),
      LibraryVersionOutOfDate: refuseUpload,
      HttpServerError: () => Effect.succeed(HttpServerResponse.empty({ status: 400 })),
    }),
  );
});

export const LibraryRoutes = Layer.mergeAll(
  HttpRouter.add("GET", `${libraryFilesPath}/:item/:version`, answerReader(serveZip)),
  HttpRouter.add("GET", `${libraryFilesPath}/:item/:version/*`, answerReader(serveFile)),
  HttpRouter.add(
    "GET",
    downloadRoute,
    answerReader(serveDownload).pipe(Effect.map(HttpServerResponse.setHeaders(anyPageCanRead))),
    { redactedParams: ["signature"] },
  ),
  HttpRouter.add(
    "GET",
    savedPageRoute,
    answerReader(servePage).pipe(Effect.map(HttpServerResponse.setHeaders(shownInAnyFrame))),
    { redactedParams: ["signature"] },
  ),
  HttpRouter.add("GET", `${libraryPreviewsPath}/:item/:version`, answerReader(servePreview)),
  ...(["GET", "PUT"] as const).map((method) =>
    HttpRouter.add(
      method,
      `${libraryUploadsPath}/:token/*`,
      receiveUpload.pipe(
        httpStorage,
        Effect.map(HttpServerResponse.setHeader("cache-control", "no-store")),
      ),
      { redactedParams: ["token"] },
    ),
  ),
);
