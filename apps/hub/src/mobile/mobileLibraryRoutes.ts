import { Effect, Layer, Option, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { CurrentCaller } from "@fleetfrog/protocol/dashboard/clientRpcs";
import {
  MobileLibraryItemUnavailableV1,
  MobileLibraryItemV1,
  MobileLibraryPageV1,
  MobileLibraryRecentV1,
} from "@fleetfrog/protocol/dashboard/mobileLibraryV1";
import { isStorableText } from "@fleetfrog/protocol/domain/storableText";
import {
  EntryCursor,
  LibraryEntry,
  LibraryTreeRead,
} from "@fleetfrog/protocol/library/libraryEntries";
import { pictureInIcon } from "@fleetfrog/protocol/library/libraryIcon";

import { pictureBytes } from "../icons/iconPictures.ts";
import { readFolder, readRecent } from "../library/browseLibrary.ts";
import {
  delivery,
  safeFileHeaders,
  sendFile,
  sendPicture,
  sendPreview,
} from "../library/deliverFile.ts";
import { findPicture } from "../library/itemIcons.ts";
import { ExcludeLibraryTrash, libraryReader } from "../library/libraryAccess.ts";
import { openFromLibrary } from "../library/openEntry.ts";
import { searchLibrary } from "../library/searchLibrary.ts";
import { isSigned, sign } from "../library/signedAddress.ts";
import { findFile, VersionAddress } from "../library/versionFiles.ts";
import { transaction } from "../persistence/transaction.ts";
import { projectAccess } from "../projects/recordAccess.ts";
import { projectPath } from "./mobileProjects.ts";
import { mobileNotFound, readMobile } from "./mobileRead.ts";

const base = "/mobile/v1/library";
const pageSize = 50;
const byName = { by: "name", descending: false } as const;
const headers = { "cache-control": "no-store" };
const invalid = HttpServerResponse.empty({ status: 400, headers });
const unavailable = HttpServerResponse.empty({ status: 503, headers });

const afterField = Schema.optionalKey(Schema.String.check(Schema.isMaxLength(8192)));
const pageQuery = HttpServerRequest.schemaSearchParams(Schema.Struct({ after: afterField }));

const searchBody = HttpServerRequest.schemaBodyJson(
  Schema.Struct({
    q: LibraryTreeRead.Search.fields.text,
    kinds: LibraryTreeRead.Search.fields.kinds,
    projects: LibraryTreeRead.Search.fields.projects,
    after: afterField,
  }),
);

const itemPath = HttpRouter.schemaPathParams(Schema.Struct({ item: LibraryEntry.fields.id }));
const folderPath = HttpRouter.schemaPathParams(Schema.Struct({ folder: LibraryEntry.fields.id }));
const versionPath = HttpRouter.schemaPathParams(VersionAddress);
const decodePath = Schema.decodeUnknownOption(Schema.String.check(isStorableText));
const decodeCursor = Schema.decodeUnknownOption(Schema.fromJsonString(EntryCursor));

const encodeRecent = HttpServerResponse.schemaJson(MobileLibraryRecentV1);
const encodePage = HttpServerResponse.schemaJson(MobileLibraryPageV1);
const encodeItem = HttpServerResponse.schemaJson(MobileLibraryItemV1);

const itemUnavailable = HttpServerResponse.schemaJson(MobileLibraryItemUnavailableV1)(
  { reason: "LibraryItemUnavailable" },
  { status: 404, headers },
);

type Scope = readonly unknown[];

const cursorAddress = (scope: Scope, data: string) =>
  JSON.stringify(["mobile-library", scope, data]);

function readCursor(after: string | undefined, scope: Scope) {
  if (after === undefined) {
    return undefined;
  }

  const [data, signature, extra] = after.split(".");

  if (
    !data ||
    !signature ||
    extra !== undefined ||
    !isSigned(cursorAddress(scope, data), signature)
  ) {
    return null;
  }

  return Option.getOrNull(decodeCursor(Buffer.from(data, "base64url").toString("utf8")));
}

function nextCursor(next: EntryCursor | null, scope: Scope) {
  if (next === null) {
    return null;
  }

  const data = Buffer.from(JSON.stringify(next)).toString("base64url");

  return data + "." + sign(cursorAddress(scope, data));
}

const versionUrl = (id: string, version: number) => `${base}/items/${id}/${version}`;

const describeIcon = (icon: string | undefined) => {
  if (icon === undefined) {
    return {};
  }

  return icon.includes(":") ? { iconUrl: `${base}/icons/${icon}` } : { icon };
};

const row = ({ contents, icon, ...entry }: LibraryEntry) => ({
  ...entry,
  ...describeIcon(icon),
  contents: contents && { ...contents, savedAt: contents.saved.at },
  previewUrl: contents?.preview ? `${versionUrl(entry.id, contents.version)}/preview` : null,
});

const listPage = Effect.fnUntraced(function* (
  filters: Omit<LibraryTreeRead["Search"], "after" | "limit">,
  cursor: string | undefined,
  mode: "search" | "project",
) {
  const { owner } = yield* CurrentCaller;
  const scope = [owner, mode, filters];
  const after = readCursor(cursor, scope);

  if (after === null) {
    return invalid;
  }

  const { entries, next } = yield* searchLibrary(
    { ...filters, ...(after && { after }), limit: pageSize },
    { countArchive: false },
  );

  return yield* encodePage({ rows: entries.map(row), next: nextCursor(next, scope) });
});

const recent = Effect.gen(function* () {
  const groups = yield* readRecent();

  return yield* encodeRecent({
    rows: groups.map(({ entries: [first, ...others], ...activity }) => ({
      ...activity,
      entries: [row(first), ...others.map(row)],
    })),
  });
});

const projectRecent = Effect.gen(function* () {
  const path = yield* projectPath.pipe(Effect.option);
  const query = yield* pageQuery.pipe(Effect.option);

  if (Option.isNone(path) || Option.isNone(query)) {
    return invalid;
  }

  const { projectId } = path.value;
  yield* projectAccess(projectId, "read");

  return yield* listPage({ projects: [projectId] }, query.value.after, "project");
});

const search = Effect.gen(function* () {
  const query = yield* searchBody.pipe(Effect.option);

  if (Option.isNone(query)) {
    return invalid;
  }

  const { q, kinds, projects, after } = query.value;

  return yield* listPage(
    {
      ...(q !== undefined && { text: q }),
      ...(kinds && { kinds }),
      ...(projects && { projects }),
    },
    after,
    "search",
  );
});

const folders = (root: boolean) =>
  Effect.gen(function* () {
    const place = root ? undefined : yield* folderPath.pipe(Effect.option);
    const query = yield* pageQuery.pipe(Effect.option);

    if (Option.isNone(query) || (place && Option.isNone(place))) {
      return invalid;
    }

    const folder = place?.value.folder;
    const { owner } = yield* CurrentCaller;
    const scope = [owner, "folders", folder ?? null];
    const after = readCursor(query.value.after, scope);

    if (after === null) {
      return invalid;
    }

    const { entries, next } = yield* readFolder(
      {
        ...(folder && { in: { folder } }),
        sort: byName,
        ...(after && { after }),
        limit: pageSize,
      },
      "activeByName",
    );

    return yield* encodePage({ rows: entries.map(row), next: nextCursor(next, scope) });
  });

const item = Effect.gen(function* () {
  const path = yield* itemPath.pipe(Effect.option);

  if (Option.isNone(path)) {
    return mobileNotFound;
  }

  const { entry, shown } = yield* openFromLibrary({ id: path.value.item }, "latest");

  if (entry.folder && !entry.folder.keepTogether) {
    return mobileNotFound;
  }

  return yield* encodeItem({
    entry: row(entry),
    version: shown?.version ?? null,
    lead: shown?.lead ?? null,
    files:
      shown?.files.map((file) => ({
        ...file,
        url:
          file.deleted || file.missing || file.sha256 === null
            ? null
            : `${versionUrl(entry.id, shown.version)}/contents/${file.path.split("/").map(encodeURIComponent).join("/")}`,
      })) ?? [],
  });
}).pipe(Effect.catchTag("LibraryItemMissing", () => itemUnavailable));

const contents = Effect.gen(function* () {
  const address = yield* versionPath.pipe(Effect.option);
  const path = decodePath((yield* HttpRouter.params)["*"]);

  if (Option.isNone(address) || Option.isNone(path)) {
    return mobileNotFound;
  }

  const reader = yield* libraryReader;

  const file = yield* findFile(reader, address.value, path.value).pipe(transaction);

  if (file?.path !== path.value || !file.sha256 || file.copies.length === 0) {
    return mobileNotFound;
  }

  const response = yield* sendFile(file, delivery(file.path, false), {
    includeFilename: false,
    verifyStored: true,
  });

  return response.status === 404 ? mobileNotFound : response;
});

const preview = Effect.gen(function* () {
  const address = yield* versionPath.pipe(Effect.option);

  if (Option.isNone(address)) {
    return mobileNotFound;
  }

  const reader = yield* libraryReader;

  return yield* sendPreview(reader, address.value);
});

const icon = Effect.gen(function* () {
  const { icon: name = "" } = yield* HttpRouter.params;
  const { owner } = yield* CurrentCaller;
  const sha256 = pictureInIcon(name);

  const picture =
    sha256 === null ? Option.fromNullOr(pictureBytes(name)) : yield* findPicture(owner, sha256);

  return Option.match(picture, { onNone: () => mobileNotFound, onSome: sendPicture });
});

function libraryResponse<E, R>(
  response: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) {
  return readMobile(
    response.pipe(
      Effect.provideService(ExcludeLibraryTrash, true),
      Effect.catchTags({
        LibraryItemMissing: () => Effect.succeed(mobileNotFound),
        LibraryUnavailable: () => Effect.succeed(unavailable),
      }),
    ),
  );
}

const safeContent = Effect.map(HttpServerResponse.setHeaders(safeFileHeaders));

export const MobileLibraryRoutes = Layer.mergeAll(
  HttpRouter.add("GET", `${base}/recent`, libraryResponse(recent)),
  HttpRouter.add("GET", `${base}/folders`, libraryResponse(folders(true))),
  HttpRouter.add("GET", `${base}/folders/:folder`, libraryResponse(folders(false))),
  HttpRouter.add("POST", `${base}/search`, libraryResponse(search)),
  HttpRouter.add("GET", `${base}/items/:item`, libraryResponse(item)),
  HttpRouter.add("GET", `${base}/icons/:icon`, libraryResponse(icon).pipe(safeContent)),
  HttpRouter.add(
    "GET",
    `${base}/items/:item/:version/contents/*`,
    libraryResponse(contents).pipe(safeContent),
    { redactedParams: ["*"] },
  ),
  HttpRouter.add(
    "GET",
    `${base}/items/:item/:version/preview`,
    libraryResponse(preview).pipe(safeContent),
  ),
  HttpRouter.add(
    "GET",
    "/mobile/v1/projects/:projectId/library/recent",
    libraryResponse(projectRecent),
  ),
);
