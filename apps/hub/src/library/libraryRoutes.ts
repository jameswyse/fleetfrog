import { Effect, Layer, Option, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { CurrentCaller } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { LibrarySaving, LibraryUploadError } from "@fleetfrog/protocol/library/libraryChanges";
import { FilePath, mediaTypeOf } from "@fleetfrog/protocol/library/libraryFiles";
import {
  LibraryFileUnexpected,
  libraryFilesPath,
  libraryIconsPath,
  libraryPreviewsPath,
  LibrarySaveProgress,
  libraryUploadsPath,
  LibraryVersion,
} from "@fleetfrog/protocol/library/libraryItem";
import { largestPage } from "@fleetfrog/protocol/library/savedPage";

import { authenticate } from "../client/clientAuthenticationLive.ts";
import { httpStorage } from "../persistence/storageFailure.ts";
import { transaction } from "../persistence/transaction.ts";
import {
  delivery,
  disposition,
  fileNotFound as notFound,
  opensByLink,
  privately,
  safeFileHeaders,
  sendFile,
  sendPicture,
  sendPreview,
  servedType,
} from "./deliverFile.ts";
import { findFolderFiles } from "./folderZip.ts";
import { requireLibrary } from "./installedLibrary.ts";
import { findPicture } from "./itemIcons.ts";
import { libraryReader } from "./libraryAccess.ts";
import { downloadRoute, openDownload } from "./libraryDownloads.ts";
import { receiveFile, uploadOffset } from "./libraryUploads.ts";
import {
  callerHoldsPage,
  describeSavedPage,
  isShownInFrame,
  openSavedPage,
  renderSavedPage,
  savedPageRoute,
  type PageHolder,
} from "./savedPages.ts";
import { findFile, VersionAddress, type VersionFile } from "./versionFiles.ts";
import { findVersionFiles, zipFiles } from "./versionZip.ts";

import type { LibraryReader } from "./libraryAccess.ts";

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

const downloadNotFound = HttpServerResponse.text(
  "No such file, or this address has expired. Ask for a new download address.",
  { status: 404 },
);

const pageNotFound = HttpServerResponse.text(
  "No such file, or this page has been open for a while. Open it again from the Library.",
  { status: 404 },
);

const isPage = ({ path }: { readonly path: string }) => mediaTypeOf(path) === "text/html";

const decodeVersionAddress = Schema.decodeUnknownOption(VersionAddress);
const decodeItem = Schema.decodeUnknownOption(LibraryVersion.fields.item);

const decodeUploadPath = Schema.decodeUnknownOption(FilePath);
const decodePath = Schema.decodeUnknownOption(Schema.String);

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

const servePreview = requestedVersion.pipe(
  Effect.flatMap((found) =>
    found === null ? Effect.succeed(notFound) : sendPreview(found.reader, found.version),
  ),
  transaction,
);

const serveIcon = Effect.gen(function* () {
  const { headers } = yield* HttpServerRequest.HttpServerRequest;
  const { sha256 = "" } = yield* HttpRouter.params;
  const caller = yield* authenticate(headers);

  if (caller._tag !== "Owner") {
    return notFound;
  }

  const picture = yield* findPicture(caller.owner, sha256);

  return Option.isSome(picture) ? yield* sendPicture(picture.value) : notFound;
});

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
      HttpServerResponse.setHeaders(answer, { ...safeFileHeaders, ...ownPolicy(answer) }),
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
  HttpRouter.add("GET", `${libraryIconsPath}/:sha256`, answerReader(serveIcon)),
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
